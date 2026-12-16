import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { describe, it } from "node:test";
import {
  DEFAULTS,
  EXPORT_APP,
  FIELD_IDS,
  buildExport,
  decodeShareHash,
  defaultState,
  encodeShareHash,
  formatPlain,
  normalizeState,
  parseImport,
  stateFingerprint,
  toCommaDecimal,
} from "../storage.js";

describe("estado guardado", () => {
  it("los valores de fábrica usan coma decimal", () => {
    for (const id of FIELD_IDS) assert.equal(DEFAULTS.fields[id].includes("."), false, id);
  });

  it("convierte el punto decimal de versiones anteriores a coma", () => {
    assert.equal(toCommaDecimal("0.25"), "0,25");
    assert.equal(toCommaDecimal("-3.5"), "-3,5");
    assert.equal(toCommaDecimal("45:00"), "45:00");
    assert.equal(toCommaDecimal("abc.d"), "abc.d");
    const state = normalizeState({ mode: "p2v", puertoSub: "time", fields: { cda: "0.23", crr: "0.00363", "puerto-time": "1:02.5" } });
    assert.equal(state.mode, "p2v");
    assert.equal(state.puertoSub, "time");
    assert.equal(state.fields.cda, "0,23");
    assert.equal(state.fields["puerto-time"], "1:02.5");
  });

  it("rechaza basura y completa con los valores de fábrica", () => {
    const state = normalizeState({
      mode: "otro",
      fields: { cda: 3, "crr-preset": "inventado", wind: "x".repeat(100) },
      segments: [],
      profiles: [{ name: "  ", fields: { cda: "0,2" } }, { name: "Cabra", fields: { cda: "0,21", evil: "1" } }, "x"],
      climbs: [{ name: "Jaizkibel", segments: [{ distance: "7,8", elevation: "455" }] }, { name: "Malo", segments: [] }],
      updatedAt: "ayer",
    });
    assert.deepEqual(state.fields, { ...DEFAULTS.fields });
    assert.equal(state.mode, "puerto");
    assert.equal(state.segments.length, DEFAULTS.segments.length);
    assert.deepEqual(state.profiles, [{ name: "Cabra", fields: { cda: "0,21" } }]);
    assert.deepEqual(state.climbs.map((c) => c.name), ["Jaizkibel"]);
    assert.equal(state.updatedAt, 0);
    assert.deepEqual(normalizeState(null), defaultState());
  });

  it("el nombre repetido (sin distinguir mayúsculas) se queda con el último", () => {
    const state = normalizeState({
      profiles: [
        { name: "Carretera", fields: { cda: "0,3" } },
        { name: "carretera", fields: { cda: "0,28" } },
      ],
    });
    assert.equal(state.profiles.length, 1);
    assert.equal(state.profiles[0].fields.cda, "0,28");
  });

  it("la huella no cambia con las fechas", () => {
    const a = defaultState();
    const b = { ...defaultState(), updatedAt: 5, exportedAt: 9 };
    assert.equal(stateFingerprint(a), stateFingerprint(b));
  });

  it("formatPlain quita ceros y usa coma", () => {
    assert.equal(formatPlain(0.00363), "0,00363");
    assert.equal(formatPlain(10), "10");
    assert.equal(formatPlain(7.8000001, 3), "7,8");
  });
});

describe("exportar e importar", () => {
  const state = normalizeState({
    mode: "cda",
    fields: { "mass-rider": "68" },
    profiles: [{ name: "Cabra", fields: { cda: "0,21", "crr-preset": "gp5000-tt" } }],
    climbs: [{ name: "Arrate", segments: [{ distance: "5,6", elevation: "420" }] }],
    updatedAt: 1000,
    exportedAt: 500,
  });

  it("ida y vuelta conserva todo y marca la fecha de exportación", () => {
    const payload = buildExport(state, 2000);
    assert.equal(payload.app, EXPORT_APP);
    assert.equal(payload.exportedAt, 2000);
    assert.equal("exportedAt" in payload.data, false);
    const parsed = parseImport(JSON.stringify(payload));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.state.exportedAt, 2000);
    assert.equal(parsed.state.updatedAt, 1000);
    assert.equal(stateFingerprint(parsed.state), stateFingerprint(state));
  });

  it("explica por qué no importa un archivo que no es suyo", () => {
    assert.equal(parseImport("no es json").ok, false);
    assert.match(parseImport(JSON.stringify({ app: "otra", data: {} })).error, /no es una copia/);
    assert.match(parseImport(JSON.stringify({ app: EXPORT_APP, schema: 99, data: {} })).error, /más nueva/);
  });
});

describe("enlace para compartir", () => {
  it("ida y vuelta de modo, campos y tramos", () => {
    const state = normalizeState({
      mode: "puerto",
      puertoSub: "segments",
      puertoKind: "wkg",
      fields: { "puerto-wkg": "4,1", wind: "-5" },
      segments: [{ distance: "2", elevation: "100" }, { distance: "3,5", elevation: "-20" }],
      profiles: [{ name: "Secreto", fields: { cda: "0,2" } }],
    });
    const hash = encodeShareHash(state);
    assert.equal(hash.includes("Secreto"), false);
    const decoded = decodeShareHash(`#${hash}`, defaultState());
    assert.equal(decoded.puertoSub, "segments");
    assert.equal(decoded.puertoKind, "wkg");
    assert.equal(decoded.fields["puerto-wkg"], "4,1");
    assert.equal(decoded.fields.wind, "-5");
    assert.deepEqual(decoded.segments, state.segments);
    assert.deepEqual(decoded.profiles, []);
  });

  it("ignora enlaces que no son de la app y conserva lo que no trae", () => {
    assert.equal(decodeShareHash("", defaultState()), null);
    assert.equal(decodeShareHash("#hola", defaultState()), null);
    const base = { ...defaultState(), mode: "p2v" };
    const decoded = decodeShareHash("#v=1&cda=0,3&crr-preset=nada", base);
    assert.equal(decoded.mode, "p2v");
    assert.equal(decoded.fields.cda, "0,3");
    assert.equal(decoded.fields["crr-preset"], DEFAULTS.fields["crr-preset"]);
  });
});

describe("service worker", () => {
  const root = new URL("../", import.meta.url);
  const sw = readFileSync(new URL("sw.js", root), "utf8");
  const assets = [...sw.match(/const ASSETS = \[([\s\S]*?)\]/)[1].matchAll(/"\.\/([^"]*)"/g)].map((m) => m[1]);

  it("guarda todos los módulos, estilos e iconos que usa la página", () => {
    const html = readFileSync(new URL("index.html", root), "utf8");
    const manifest = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
    const needed = new Set([
      ...[...html.matchAll(/(?:href|src)="([^":#]+)"/g)].map((m) => m[1]),
      ...manifest.icons.map((icon) => icon.src),
    ]);
    for (const file of ["app.js", "physics.js", "storage.js"]) {
      const code = readFileSync(new URL(file, root), "utf8");
      for (const m of code.matchAll(/from "\.\/([^"]+)"/g)) needed.add(m[1]);
    }
    for (const file of needed) {
      assert.ok(existsSync(new URL(file, root)), `${file} no existe`);
      assert.ok(assets.includes(file), `${file} falta en ASSETS de sw.js`);
    }
  });

  it("todo lo que lista existe", () => {
    for (const file of assets.filter(Boolean)) assert.ok(existsSync(new URL(file, root)), file);
  });
});
