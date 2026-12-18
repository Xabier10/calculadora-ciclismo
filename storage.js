/**
 * Estado guardado de la app: localStorage, exportar/importar a un archivo
 * (para guardarlo en iCloud Drive) y enlaces para compartir.
 *
 * Sin DOM: se puede probar con node --test.
 */

import { CRR_PRESETS, cdaFromPowerAndSpeed, parseDecimal } from "./physics.js";

export const STORAGE_KEY = "calculadora-ciclismo";
export const EXPORT_APP = "calculadora-ciclismo";
export const EXPORT_SCHEMA = 1;
/** Nombre fijo: al guardar en iCloud Drive se sustituye el archivo anterior. */
export const EXPORT_FILE_NAME = "calculadora-ciclismo.json";
export const SHARE_VERSION = "1";

export const MODES = ["puerto", "v2p", "p2v", "cda"];
export const SUBS = ["power", "time", "segments"];
export const KINDS = ["power", "wkg"];
export const PRESET_IDS = [...CRR_PRESETS.map((preset) => preset.id), "manual"];

export const COMPARE_FIELD_IDS = ["cmp-mass-rider", "cmp-mass-bike", "cmp-cda", "cmp-crr", "cmp-power"];

export const FIELD_IDS = [
  "puerto-distance",
  "puerto-elevation",
  "mass-rider",
  "mass-bike",
  "puerto-power",
  "puerto-wkg",
  "puerto-time",
  "v2p-speed",
  "p2v-power",
  "cda-power",
  "cda-speed",
  "altitude",
  "grade",
  "wind",
  "eta",
  "cda",
  "crr",
  "crr-preset",
  ...COMPARE_FIELD_IDS,
];

const TEXT_FIELD_IDS = new Set(["puerto-time", "crr-preset"]);

/** Lo que se guarda de cada prueba de CdA: la potencia y velocidad medias y las condiciones de ese día. */
export const TEST_FIELD_IDS = ["cda-power", "cda-speed", "mass-rider", "mass-bike", "altitude", "grade", "wind", "eta", "crr"];
export const MAX_TESTS = 500;
const MAX_NOTE = 80;

/** Lo que guarda un perfil de ciclista y bici. */
export const PROFILE_FIELD_IDS = ["mass-rider", "mass-bike", "cda", "crr-preset", "crr", "eta"];

const MAX_ITEMS = 50;
const MAX_NAME = 40;
const MAX_FIELD = 32;

export const DEFAULTS = Object.freeze({
  mode: "puerto",
  puertoSub: "power",
  puertoKind: "power",
  fields: Object.freeze({
    "puerto-distance": "10",
    "puerto-elevation": "800",
    "mass-rider": "75",
    "mass-bike": "9",
    "puerto-power": "250",
    "puerto-wkg": "3,333",
    "puerto-time": "45:00",
    "v2p-speed": "40",
    "p2v-power": "250",
    "cda-power": "200",
    "cda-speed": "35",
    altitude: "0",
    grade: "0",
    wind: "0",
    eta: "3",
    cda: "0,25",
    crr: "0,00363",
    "crr-preset": "gp5000",
    "cmp-mass-rider": "",
    "cmp-mass-bike": "",
    "cmp-cda": "",
    "cmp-crr": "",
    "cmp-power": "",
  }),
  segments: Object.freeze([
    Object.freeze({ distance: "3", elevation: "150" }),
    Object.freeze({ distance: "4", elevation: "440" }),
    Object.freeze({ distance: "3", elevation: "210" }),
  ]),
});

/** Copia de los valores de fábrica, lista para modificar. */
export function defaultState() {
  return {
    mode: DEFAULTS.mode,
    puertoSub: DEFAULTS.puertoSub,
    puertoKind: DEFAULTS.puertoKind,
    fields: { ...DEFAULTS.fields },
    segments: DEFAULTS.segments.map((segment) => ({ ...segment })),
    profiles: [],
    climbs: [],
    tests: [],
    updatedAt: 0,
    exportedAt: 0,
  };
}

/** «0.25» → «0,25». Solo toca textos que son un número; lo demás lo deja igual. */
export function toCommaDecimal(text) {
  if (typeof text !== "string") return text;
  return /^\s*[+\-]?(\d*\.\d+|\d+\.)\s*$/.test(text) ? text.replace(".", ",") : text;
}

/** Número → texto con coma decimal y sin ceros de más. */
export function formatPlain(value, maxDigits = 6) {
  if (!Number.isFinite(value)) return "";
  const rounded = Number(value.toFixed(maxDigits));
  return String(rounded).replace(".", ",");
}

function isRecord(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function cleanField(id, value) {
  if (typeof value !== "string" || value.length > MAX_FIELD) return null;
  if (id === "crr-preset") return PRESET_IDS.includes(value) ? value : null;
  return TEXT_FIELD_IDS.has(id) ? value : toCommaDecimal(value);
}

function cleanName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ").slice(0, MAX_NAME);
  return name || null;
}

function cleanSegments(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) return null;
  const out = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const distance = cleanField("segment", item.distance);
    const elevation = cleanField("segment", item.elevation);
    if (distance == null || elevation == null) return null;
    out.push({ distance, elevation });
  }
  return out;
}

function cleanList(value, cleanItem) {
  if (!Array.isArray(value)) return [];
  const byName = new Map();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = cleanName(item.name);
    if (!name) continue;
    const cleaned = cleanItem(item);
    if (cleaned) byName.set(name.toLocaleLowerCase("es"), { name, ...cleaned });
    if (byName.size >= MAX_ITEMS) break;
  }
  return [...byName.values()];
}

function cleanProfile(item) {
  if (!isRecord(item.fields)) return null;
  const fields = {};
  for (const id of PROFILE_FIELD_IDS) {
    const value = cleanField(id, item.fields[id]);
    if (value != null) fields[id] = value;
  }
  return Object.keys(fields).length ? { fields } : null;
}

function cleanClimb(item) {
  const segments = cleanSegments(item.segments);
  return segments ? { segments } : null;
}

function cleanTest(item) {
  if (!isRecord(item) || !isRecord(item.fields)) return null;
  if (typeof item.id !== "string" || !/^[a-z0-9-]{1,24}$/.test(item.id)) return null;
  if (typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)) return null;
  if (Number.isNaN(Date.parse(`${item.date}T00:00:00Z`))) return null;
  const fields = {};
  for (const id of TEST_FIELD_IDS) {
    const value = cleanField(id, item.fields[id]);
    if (value == null) return null;
    fields[id] = value;
  }
  const note = typeof item.note === "string" ? item.note.trim().replace(/\s+/g, " ").slice(0, MAX_NOTE) : "";
  return { id: item.id, date: item.date, note, fields };
}

/** Pruebas válidas, sin repetir id y en orden cronológico (la más antigua primero). */
export function cleanTests(value) {
  if (!Array.isArray(value)) return [];
  const byId = new Map();
  for (const item of value) {
    const test = cleanTest(item);
    if (test) byId.set(test.id, test);
  }
  return sortTests([...byId.values()]).slice(-MAX_TESTS);
}

export function sortTests(tests) {
  return tests.sort((a, b) => (a.date === b.date ? a.id.localeCompare(b.id) : a.date.localeCompare(b.date)));
}

/** Id corto y ordenable: momento de creación en base 36 más un trozo al azar. */
export function newTestId(now = Date.now(), random = Math.random) {
  return `${now.toString(36)}-${Math.floor(random() * 36 ** 4).toString(36).padStart(4, "0")}`;
}

function cleanTime(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Valida cualquier cosa leída de localStorage, de un archivo importado o
 * de una versión anterior, y la completa con los valores de fábrica.
 */
export function normalizeState(raw) {
  const state = defaultState();
  if (!isRecord(raw)) return state;
  if (MODES.includes(raw.mode)) state.mode = raw.mode;
  if (SUBS.includes(raw.puertoSub)) state.puertoSub = raw.puertoSub;
  if (KINDS.includes(raw.puertoKind)) state.puertoKind = raw.puertoKind;
  if (isRecord(raw.fields)) {
    for (const id of FIELD_IDS) {
      const value = cleanField(id, raw.fields[id]);
      if (value != null) state.fields[id] = value;
    }
  }
  state.segments = cleanSegments(raw.segments) ?? state.segments;
  state.profiles = cleanList(raw.profiles, cleanProfile);
  state.climbs = cleanList(raw.climbs, cleanClimb);
  state.tests = cleanTests(raw.tests);
  state.updatedAt = cleanTime(raw.updatedAt);
  state.exportedAt = cleanTime(raw.exportedAt);
  return state;
}

/** Los datos sin marcas de tiempo, para saber si algo ha cambiado. */
export function stateFingerprint(state) {
  const { updatedAt, exportedAt, ...data } = state;
  return JSON.stringify(data);
}

export function buildExport(state, now = Date.now()) {
  const { exportedAt, ...data } = state;
  return { app: EXPORT_APP, schema: EXPORT_SCHEMA, exportedAt: now, data };
}

export function parseImport(text) {
  if (typeof text !== "string" || text.length > 1_000_000) {
    return { ok: false, error: "El archivo no es una copia de la calculadora." };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, error: "El archivo no se puede leer: no es JSON válido." };
  }
  if (!isRecord(payload) || payload.app !== EXPORT_APP || !isRecord(payload.data)) {
    return { ok: false, error: "El archivo no es una copia de la calculadora." };
  }
  if (typeof payload.schema !== "number" || payload.schema > EXPORT_SCHEMA) {
    return { ok: false, error: "La copia es de una versión más nueva de la app. Recarga la app e inténtalo otra vez." };
  }
  const state = normalizeState(payload.data);
  state.exportedAt = cleanTime(payload.exportedAt);
  return { ok: true, state };
}

/** Enlace para compartir: modo, campos y tramos (sin perfiles ni puertos guardados). */
export function encodeShareHash(state) {
  const params = new URLSearchParams();
  params.set("v", SHARE_VERSION);
  params.set("m", state.mode);
  params.set("s", state.puertoSub);
  params.set("k", state.puertoKind);
  for (const id of FIELD_IDS) {
    const value = state.fields[id];
    if (typeof value === "string" && value !== "") params.set(id, value);
  }
  if (state.mode === "puerto" && state.puertoSub === "segments") {
    params.set("seg", state.segments.map((segment) => `${segment.distance}:${segment.elevation}`).join(";"));
  }
  return params.toString();
}

/** Devuelve el estado de `base` con lo que trae el enlace, o null si el enlace no es de la app. */
export function decodeShareHash(hash, base) {
  const text = String(hash ?? "").replace(/^#/, "");
  if (!text) return null;
  const params = new URLSearchParams(text);
  if (params.get("v") !== SHARE_VERSION) return null;
  const raw = {
    ...base,
    mode: params.get("m"),
    puertoSub: params.get("s"),
    puertoKind: params.get("k"),
    fields: { ...base.fields },
  };
  for (const id of FIELD_IDS) {
    if (params.has(id)) raw.fields[id] = params.get(id);
  }
  if (params.has("seg")) {
    raw.segments = params
      .get("seg")
      .split(";")
      .map((pair) => {
        const [distance = "", elevation = ""] = pair.split(":");
        return { distance, elevation };
      });
  }
  const state = normalizeState(raw);
  // Lo que no venía en el enlace se queda como estaba.
  if (!MODES.includes(raw.mode)) state.mode = base.mode;
  if (!SUBS.includes(raw.puertoSub)) state.puertoSub = base.puertoSub;
  if (!KINDS.includes(raw.puertoKind)) state.puertoKind = base.puertoKind;
  return state;
}

/** CdA de una prueba con las condiciones guardadas en ella (no con las de ahora). */
export function evaluateTest(test) {
  const n = (id) => parseDecimal(test.fields[id]);
  return cdaFromPowerAndSpeed({
    powerW: n("cda-power"),
    vKmh: n("cda-speed"),
    riderMassKg: n("mass-rider"),
    bikeMassKg: n("mass-bike"),
    altitudeM: n("altitude"),
    gradePercent: n("grade"),
    windHeadKmh: n("wind"),
    etaPercent: n("eta"),
    crr: n("crr"),
  });
}

export const TESTS_CSV_FILE_NAME = "pruebas-cda.csv";

const CSV_COLUMNS = [
  ["Fecha", (t) => t.date],
  ["Nota", (t) => t.note],
  ["Potencia media (W)", (t) => t.fields["cda-power"]],
  ["Velocidad media (km/h)", (t) => t.fields["cda-speed"]],
  ["CdA (m²)", (t, r) => (r.ok ? formatPlain(r.cda, 4) : "")],
  ["Ciclista (kg)", (t) => t.fields["mass-rider"]],
  ["Bici (kg)", (t) => t.fields["mass-bike"]],
  ["Altitud (m)", (t) => t.fields.altitude],
  ["Pendiente (%)", (t) => t.fields.grade],
  ["Viento en contra (km/h)", (t) => t.fields.wind],
  ["Pérdidas (%)", (t) => t.fields.eta],
  ["Crr", (t) => t.fields.crr],
];

function csvCell(value) {
  const text = String(value ?? "");
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Hoja de pruebas para Numbers o Excel en español: punto y coma como
 * separador, coma decimal y BOM para que Excel lea bien las tildes.
 */
export function buildTestsCsv(tests) {
  const lines = [CSV_COLUMNS.map(([label]) => csvCell(label)).join(";")];
  for (const test of tests) {
    const result = evaluateTest(test);
    lines.push(CSV_COLUMNS.map(([, get]) => csvCell(get(test, result))).join(";"));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
