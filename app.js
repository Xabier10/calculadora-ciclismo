import {
  CRR_PRESETS,
  cdaFromPowerAndSpeed,
  climbFromPower,
  climbFromTime,
  climbSegmentsFromPower,
  formatDuration,
  formatSignedDuration,
  parseDecimal,
  parseDuration,
  powerFromSpeed,
  speedFromPower,
  standardAtmosphere,
} from "./physics.js";
import {
  COMPARE_FIELD_IDS,
  EXPORT_FILE_NAME,
  FIELD_IDS,
  PROFILE_FIELD_IDS,
  STORAGE_KEY,
  buildExport,
  decodeShareHash,
  defaultState,
  encodeShareHash,
  formatPlain,
  normalizeState,
  parseImport,
  stateFingerprint,
} from "./storage.js";

const MIRRORS = [
  ["mass-rider", "puerto-mass-rider"],
  ["mass-bike", "puerto-mass-bike"],
  ["cda", "p2v-cda"],
];

const $ = (id) => document.getElementById(id);

/** Todo lo que no vive en las casillas: modo, tramos, perfiles, puertos y fechas. */
let state = defaultState();
let lastFingerprint = null;
let quiet = false;
let announceTimer = 0;
let toastTimer = 0;

/* ---------- Formato ---------- */

function formatNumber(value, digits) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("es-ES", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(value);
}

function formatWatts(value) {
  if (!Number.isFinite(value)) return "—";
  const digits = Math.abs(value - Math.round(value)) < 0.05 ? 0 : 1;
  return formatNumber(value, digits);
}

function formatSigned(value, digits) {
  if (!Number.isFinite(value)) return "—";
  const text = formatNumber(Math.abs(value), digits);
  if (Number(text.replace(",", ".")) === 0) return `±${text}`;
  return `${value > 0 ? "+" : "−"}${text}`;
}

const dateFormat = new Intl.DateTimeFormat("es-ES", {
  day: "numeric",
  month: "numeric",
  year: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatDate(ms) {
  return ms > 0 ? dateFormat.format(new Date(ms)).replace(", ", " a las ") : "";
}

/* ---------- Casillas y estado ---------- */

function copyMirrors(fromId) {
  for (const [canonical, mirror] of MIRRORS) {
    if (fromId === canonical) $(mirror).value = $(canonical).value;
    if (fromId === mirror) $(canonical).value = $(mirror).value;
  }
}

function syncAllMirrors() {
  for (const [canonical, mirror] of MIRRORS) $(mirror).value = $(canonical).value;
}

function applyPreset(overwrite) {
  const select = $("crr-preset");
  const input = $("crr");
  const known = CRR_PRESETS.find((preset) => preset.id === select.value);
  if (known) {
    if (overwrite) input.value = formatPlain(known.crr);
    input.readOnly = true;
    input.tabIndex = -1;
  } else {
    input.readOnly = false;
    input.tabIndex = 0;
  }
}

function setDisabled(id, disabled) {
  const input = $(id);
  input.disabled = disabled;
  const control = input.closest(".control");
  control.classList.toggle("is-disabled", disabled);
  for (const button of control.querySelectorAll("button")) button.disabled = disabled;
}

function applyChrome() {
  const { mode, puertoSub, puertoKind } = state;
  document.body.dataset.mode = mode;
  document.body.dataset.sub = puertoSub;
  document.body.dataset.kind = puertoKind;
  for (const button of document.querySelectorAll(".tab")) {
    const selected = button.dataset.mode === mode;
    button.setAttribute("aria-selected", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  }
  for (const panel of document.querySelectorAll(".panel")) {
    panel.hidden = !panel.classList.contains(`panel-${mode}`);
  }
  for (const button of document.querySelectorAll("[data-sub]")) {
    button.setAttribute("aria-pressed", button.dataset.sub === puertoSub ? "true" : "false");
  }
  for (const button of document.querySelectorAll("[data-kind]")) {
    button.setAttribute("aria-pressed", button.dataset.kind === puertoKind ? "true" : "false");
  }
  const powerDriven = puertoKind === "power";
  $("puerto-power").readOnly = !powerDriven;
  $("puerto-wkg").readOnly = powerDriven;
  $("puerto-power").tabIndex = powerDriven ? 0 : -1;
  $("puerto-wkg").tabIndex = powerDriven ? -1 : 0;
  // En Puerto la pendiente sale de distancia y desnivel.
  setDisabled("grade", mode === "puerto");
  // Comparar: la potencia de B no pinta cuando el dato de entrada es la velocidad o el tiempo,
  // y el CdA de B no pinta cuando el CdA es lo que se calcula.
  setDisabled("cmp-power", mode === "v2p" || (mode === "puerto" && puertoSub === "time"));
  setDisabled("cmp-cda", mode === "cda");
}

function readFields() {
  const fields = {};
  for (const id of FIELD_IDS) fields[id] = $(id).value;
  return fields;
}

function collectState() {
  return { ...state, fields: readFields() };
}

function writeFields(fields) {
  for (const id of FIELD_IDS) {
    if (typeof fields[id] === "string") $(id).value = fields[id];
  }
}

/** Pone un estado completo en la página (al arrancar, importar, abrir un enlace o restablecer). */
function applyState(next) {
  const { fields, ...rest } = next;
  state = rest;
  writeFields(fields);
  applyPreset(true);
  syncAllMirrors();
  renderSegments();
  applyChrome();
}

/* ---------- Validación visual ---------- */

function clearInvalid() {
  for (const node of document.querySelectorAll(".is-invalid")) node.classList.remove("is-invalid");
}

function markInvalid(id) {
  const control = $(id)?.closest(".control");
  if (control) control.classList.add("is-invalid");
}

function readNumbers(ids) {
  const values = {};
  let missing = false;
  for (const id of ids) {
    const value = parseDecimal($(id).value);
    if (value == null) {
      markInvalid(id);
      missing = true;
    } else {
      values[id] = value;
    }
  }
  if (missing) {
    return { ok: false, error: "Revisa los campos marcados: hace falta un número. La coma decimal también vale." };
  }
  return { ok: true, values };
}

/* ---------- Resultado ---------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function stat(label, value) {
  const wrap = el("div");
  wrap.append(el("span", "stat-label", label), el("span", "stat-value", value));
  return wrap;
}

function stats(...items) {
  const grid = el("div", "stats");
  grid.append(...items);
  return grid;
}

function hero(label, value, unit) {
  const block = el("div");
  const line = el("div", "hero-line");
  line.append(el("span", "hero-value", value), el("span", "hero-unit", unit));
  block.append(el("p", "hero-label", label), line);
  return block;
}

function note(text) {
  return el("p", "note", text);
}

/** Barra con rodadura, gravedad y aero en la rueda, y las pérdidas. */
function breakdown(result, Prider) {
  const wrap = el("div");
  const parts = [
    ["Rodadura", result.Proll, "roll"],
    ["Gravedad", result.Pgrav, "grav"],
    ["Aero", result.Paero, "aero"],
  ];
  if (parts.every(([, value]) => value >= -0.05)) {
    const total = parts.reduce((sum, [, value]) => sum + Math.max(0, value), 0);
    if (total > 0) {
      const bar = el("div", "stack");
      bar.setAttribute("aria-hidden", "true");
      for (const [, value, key] of parts) {
        const seg = el("span", key);
        seg.style.flex = String(Math.max(0, value) / total);
        bar.append(seg);
      }
      wrap.append(bar);
    }
  }
  const list = el("ul", "legend");
  for (const [label, value, key] of parts) {
    const item = el("li");
    const swatch = el("span", `swatch ${key}`);
    swatch.setAttribute("aria-hidden", "true");
    item.append(swatch, document.createTextNode(`${label} ${formatWatts(value)} W`));
    list.append(item);
  }
  wrap.append(list);
  wrap.append(note(`En rueda ${formatWatts(result.Pwheel)} W · pérdidas ${formatWatts(Prider - result.Pwheel)} W`));
  return wrap;
}

function segmentTable(result) {
  const table = el("table", "seg-table");
  const head = el("tr");
  for (const label of ["Tramo", "km", "%", "km/h", "Tiempo"]) head.append(el("th", null, label));
  const thead = el("thead");
  thead.append(head);
  const tbody = el("tbody");
  result.segments.forEach((segment, index) => {
    const row = el("tr");
    for (const text of [
      String(index + 1),
      formatNumber(segment.distanceKm, 2),
      formatNumber(segment.gradePercent, 1),
      formatNumber(segment.vKmh, 1),
      formatDuration(segment.timeSeconds),
    ]) {
      row.append(el("td", null, text));
    }
    tbody.append(row);
  });
  table.append(thead, tbody);
  return table;
}

function showError(message) {
  const p = el("p", "error", message);
  $("result").replaceChildren(p);
  announce(message);
}

function announce(text) {
  // Se espera a que se deje de escribir: si no, el lector de pantalla lee cada tecla.
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    $("announce").textContent = text;
  }, 800);
}

/* ---------- Cálculo ---------- */

function sharedParams(values) {
  return {
    riderMassKg: values["mass-rider"],
    bikeMassKg: values["mass-bike"],
    altitudeM: values.altitude,
    windHeadKmh: values.wind,
    etaPercent: values.eta,
    crr: values.crr,
  };
}

function fail(error) {
  return { ok: false, error };
}

/**
 * Lee las casillas del modo activo y devuelve qué función de physics.js
 * llamar y con qué parámetros. La comparación A/B reutiliza esto mismo.
 */
function buildCalc() {
  const base = ["mass-rider", "mass-bike", "altitude", "wind", "eta", "crr"];
  const { mode, puertoSub, puertoKind } = state;

  if (mode === "puerto") {
    const ids = [...base, "cda"];
    if (puertoSub !== "segments") ids.push("puerto-distance", "puerto-elevation");
    if (puertoSub !== "time") ids.push(puertoKind === "power" ? "puerto-power" : "puerto-wkg");
    const env = readNumbers(ids);
    if (!env.ok) return env;
    const v = env.values;
    const params = { ...sharedParams(v), cda: v.cda };
    if (puertoSub === "time") {
      const timeSeconds = parseDuration($("puerto-time").value);
      if (timeSeconds == null) {
        markInvalid("puerto-time");
        return fail("El tiempo tiene que ir en mm:ss o h:mm:ss. Por ejemplo 54:02 o 1:12:00.");
      }
      return {
        ok: true,
        kind: "climb-time",
        run: climbFromTime,
        params: { ...params, distanceKm: v["puerto-distance"], elevationM: v["puerto-elevation"], timeSeconds },
      };
    }
    const powerW = puertoKind === "wkg" ? v["puerto-wkg"] * v["mass-rider"] : v["puerto-power"];
    if (puertoSub === "segments") {
      const segments = [];
      let bad = false;
      state.segments.forEach((segment, index) => {
        const distanceKm = parseDecimal(segment.distance);
        const elevationM = parseDecimal(segment.elevation);
        if (distanceKm == null) markInvalid(`seg-${index}-distance`);
        if (elevationM == null) markInvalid(`seg-${index}-elevation`);
        if (distanceKm == null || elevationM == null) bad = true;
        segments.push({ distanceKm, elevationM });
      });
      if (bad) return fail("Revisa los tramos marcados: cada uno necesita distancia y desnivel.");
      return { ok: true, kind: "segments", run: climbSegmentsFromPower, params: { ...params, powerW, segments } };
    }
    return {
      ok: true,
      kind: "climb-power",
      run: climbFromPower,
      params: { ...params, distanceKm: v["puerto-distance"], elevationM: v["puerto-elevation"], powerW },
    };
  }

  if (mode === "v2p") {
    const env = readNumbers([...base, "grade", "cda", "v2p-speed"]);
    if (!env.ok) return env;
    const v = env.values;
    return {
      ok: true,
      kind: "v2p",
      run: powerFromSpeed,
      params: { ...sharedParams(v), gradePercent: v.grade, cda: v.cda, vKmh: v["v2p-speed"] },
    };
  }

  if (mode === "p2v") {
    const env = readNumbers([...base, "grade", "cda", "p2v-power"]);
    if (!env.ok) return env;
    const v = env.values;
    return {
      ok: true,
      kind: "p2v",
      run: speedFromPower,
      params: { ...sharedParams(v), gradePercent: v.grade, cda: v.cda, powerW: v["p2v-power"] },
    };
  }

  const env = readNumbers([...base, "grade", "cda-power", "cda-speed"]);
  if (!env.ok) return env;
  const v = env.values;
  return {
    ok: true,
    kind: "cda",
    run: cdaFromPowerAndSpeed,
    params: { ...sharedParams(v), gradePercent: v.grade, powerW: v["cda-power"], vKmh: v["cda-speed"] },
  };
}

function renderResult(kind, r) {
  let nodes;
  let spoken;
  if (kind === "climb-power") {
    nodes = [
      hero("Velocidad", formatNumber(r.vKmh, 2), "km/h"),
      stats(
        stat("Tiempo", formatDuration(r.timeSeconds)),
        stat("VAM", `${formatNumber(r.vam, 0)} m/h`),
        stat("Pendiente", `${formatNumber(r.gradePercent, 2)} %`),
        stat("W/kg", formatNumber(r.wkg, 3)),
      ),
      breakdown(r, r.powerW),
    ];
    spoken = `Velocidad ${formatNumber(r.vKmh, 2)} km/h, tiempo ${formatDuration(r.timeSeconds)}`;
  } else if (kind === "climb-time") {
    nodes = [
      hero("Potencia", formatWatts(r.powerW), "W"),
      stats(
        stat("W/kg", formatNumber(r.wkg, 3)),
        stat("Velocidad", `${formatNumber(r.vKmh, 2)} km/h`),
        stat("VAM", `${formatNumber(r.vam, 0)} m/h`),
        stat("Pendiente", `${formatNumber(r.gradePercent, 2)} %`),
      ),
      breakdown(r, r.powerW),
    ];
    spoken = `Potencia ${formatWatts(r.powerW)} vatios, ${formatNumber(r.wkg, 2)} W/kg`;
  } else if (kind === "segments") {
    nodes = [
      hero("Tiempo", formatDuration(r.timeSeconds), ""),
      stats(
        stat("Velocidad media", `${formatNumber(r.vKmh, 2)} km/h`),
        stat("VAM", `${formatNumber(r.vam, 0)} m/h`),
        stat("Distancia", `${formatNumber(r.distanceKm, 2)} km`),
        stat("Pendiente media", `${formatNumber(r.gradePercent, 2)} %`),
        stat("Potencia", `${formatWatts(r.powerW)} W`),
        stat("W/kg", formatNumber(r.wkg, 3)),
      ),
    ];
    if (r.averageTimeSeconds != null && r.segments.length > 1) {
      nodes.push(
        note(
          `Con la pendiente media saldría ${formatDuration(r.averageTimeSeconds)}: por tramos son ${formatSignedDuration(
            r.timeSeconds - r.averageTimeSeconds,
          )}.`,
        ),
      );
    }
    nodes.push(segmentTable(r), breakdown(r, r.powerW));
    spoken = `Tiempo ${formatDuration(r.timeSeconds)}, velocidad media ${formatNumber(r.vKmh, 1)} km/h`;
  } else if (kind === "v2p") {
    nodes = [
      hero("Potencia", formatWatts(r.Prider), "W"),
      breakdown(r, r.Prider),
      stats(stat("W/kg", formatNumber(r.wkg, 3)), stat("Velocidad del aire", `${formatNumber(r.vAir * 3.6, 1)} km/h`)),
    ];
    if (r.Prider < 0) {
      nodes.push(note("Potencia negativa: a esta velocidad la pendiente o el viento empujan y habría que frenar."));
    }
    spoken = `Potencia ${formatWatts(r.Prider)} vatios`;
  } else if (kind === "p2v") {
    nodes = [
      hero("Velocidad", formatNumber(r.vKmh, 2), "km/h"),
      stats(stat("W/kg", formatNumber(r.wkg, 3)), stat("Potencia", `${formatWatts(r.powerW)} W`)),
      breakdown(r, r.powerW),
    ];
    spoken = `Velocidad ${formatNumber(r.vKmh, 2)} km/h`;
  } else {
    nodes = [
      hero("CdA", formatNumber(r.cda, 3), "m²"),
      stats(
        stat("W/kg", formatNumber(r.wkg, 3)),
        stat("Potencia", `${formatWatts(r.powerW)} W`),
        stat("Velocidad", `${formatNumber(r.vKmh, 2)} km/h`),
      ),
    ];
    spoken = `CdA ${formatNumber(r.cda, 3)} metros cuadrados`;
  }
  $("result").replaceChildren(...nodes);
  announce(spoken);
}

/* ---------- Comparar con B ---------- */

const COMPARE_MAP = [
  ["cmp-mass-rider", "riderMassKg", "ciclista", "kg"],
  ["cmp-mass-bike", "bikeMassKg", "bici", "kg"],
  ["cmp-cda", "cda", "CdA", "m²"],
  ["cmp-crr", "crr", "Crr", ""],
  ["cmp-power", "powerW", "potencia", "W"],
];

function readOverrides() {
  const overrides = {};
  const labels = [];
  let bad = false;
  for (const [id, key, label, unit] of COMPARE_MAP) {
    const input = $(id);
    if (input.disabled || input.value.trim() === "") continue;
    const value = parseDecimal(input.value);
    if (value == null) {
      markInvalid(id);
      bad = true;
      continue;
    }
    overrides[key] = value;
    labels.push(`${label} ${input.value.trim()}${unit ? ` ${unit}` : ""}`);
  }
  if (bad) return fail("Revisa los campos marcados de B.");
  return { ok: true, overrides, labels };
}

function compareRow(label, a, b, delta) {
  const row = el("div", "compare-row");
  const right = el("span");
  right.append(document.createTextNode(`${a} → ${b} `), el("b", null, delta));
  row.append(el("span", null, label), right);
  return row;
}

function setCompareChip(text, worse) {
  const chip = $("compare-chip");
  chip.hidden = text == null;
  chip.textContent = text ?? "";
  chip.classList.toggle("worse", Boolean(worse));
}

function renderCompare(calc, a) {
  const out = $("compare-result");
  const summary = $("compare-summary");
  const read = calc?.ok && a?.ok ? readOverrides() : null;
  if (!read || (read.ok && read.labels.length === 0)) {
    out.replaceChildren();
    summary.textContent = "Cambia un dato y mira la diferencia";
    setCompareChip(null);
    return;
  }
  if (!read.ok) {
    out.replaceChildren(el("p", "error", read.error));
    setCompareChip("—");
    return;
  }
  summary.textContent = `B: ${read.labels.join(" · ")}`;
  const b = calc.run({ ...calc.params, ...read.overrides });
  if (!b.ok) {
    out.replaceChildren(el("p", "error", `B: ${b.error}`));
    setCompareChip("—");
    return;
  }
  const rows = [];
  let chip;
  let worse;
  if (calc.kind === "climb-power" || calc.kind === "segments") {
    const dt = b.timeSeconds - a.timeSeconds;
    chip = formatSignedDuration(dt);
    worse = Math.round(dt) > 0;
    rows.push(
      compareRow("Tiempo", formatDuration(a.timeSeconds), formatDuration(b.timeSeconds), chip),
      compareRow("Velocidad", formatNumber(a.vKmh, 2), formatNumber(b.vKmh, 2), `${formatSigned(b.vKmh - a.vKmh, 2)} km/h`),
      compareRow("W/kg", formatNumber(a.wkg, 2), formatNumber(b.wkg, 2), formatSigned(b.wkg - a.wkg, 2)),
    );
  } else if (calc.kind === "climb-time" || calc.kind === "v2p") {
    const pa = calc.kind === "v2p" ? a.Prider : a.powerW;
    const pb = calc.kind === "v2p" ? b.Prider : b.powerW;
    chip = `${formatSigned(pb - pa, 0)} W`;
    worse = pb - pa > 0.5;
    rows.push(
      compareRow("Potencia", `${formatWatts(pa)} W`, `${formatWatts(pb)} W`, chip),
      compareRow("W/kg", formatNumber(a.wkg, 2), formatNumber(b.wkg, 2), formatSigned(b.wkg - a.wkg, 2)),
    );
  } else if (calc.kind === "p2v") {
    chip = `${formatSigned(b.vKmh - a.vKmh, 2)} km/h`;
    worse = b.vKmh - a.vKmh < -0.005;
    rows.push(compareRow("Velocidad", formatNumber(a.vKmh, 2), formatNumber(b.vKmh, 2), chip));
  } else {
    chip = `${formatSigned(b.cda - a.cda, 3)} m²`;
    worse = b.cda - a.cda > 0.0005;
    rows.push(compareRow("CdA", formatNumber(a.cda, 3), formatNumber(b.cda, 3), chip));
  }
  out.replaceChildren(...rows);
  setCompareChip(chip, worse);
}

/* ---------- Resumen de parámetros ---------- */

function updateParamsSummary() {
  const altitude = parseDecimal($("altitude").value);
  let rhoText = "—";
  let sentence = "Densidad del aire: —";
  if (altitude != null && altitude >= -500 && altitude <= 11000) {
    const air = standardAtmosphere(altitude);
    if (air) {
      rhoText = formatNumber(air.rho, 3);
      sentence = `Densidad del aire: ${rhoText} kg/m³ · ${formatNumber(air.T, 1)} K · ${formatNumber(air.p / 100, 0)} hPa`;
    }
  }
  $("air-line").textContent = sentence;

  const parts = [`ρ ${rhoText}`];
  const cda = parseDecimal($("cda").value);
  if (state.mode !== "cda") parts.push(`CdA ${cda == null ? "—" : formatPlain(cda, 3)}`);
  const wind = parseDecimal($("wind").value);
  if (wind == null) parts.push("viento —");
  else if (wind === 0) parts.push("sin viento");
  else parts.push(`viento ${wind > 0 ? "en contra" : "a favor"} ${formatPlain(Math.abs(wind), 1)}`);
  const crr = parseDecimal($("crr").value);
  parts.push(`Crr ${crr == null ? "—" : formatPlain(crr, 5)}`);
  $("params-summary").textContent = parts.join(" · ");
}

/* ---------- Recalcular ---------- */

function syncPowerPair(editedId) {
  const rider = parseDecimal($("mass-rider").value);
  if (!(rider > 0)) return;
  if (state.puertoKind === "power" && editedId !== "puerto-wkg") {
    const power = parseDecimal($("puerto-power").value);
    if (power != null) $("puerto-wkg").value = formatNumber(power / rider, 3);
  } else if (state.puertoKind === "wkg" && editedId !== "puerto-power") {
    const wkg = parseDecimal($("puerto-wkg").value);
    if (wkg != null) $("puerto-power").value = formatWatts(wkg * rider);
  }
}

function updateSegmentsTotal() {
  let distance = 0;
  let elevation = 0;
  for (const segment of state.segments) {
    distance += parseDecimal(segment.distance) ?? NaN;
    elevation += parseDecimal(segment.elevation) ?? NaN;
  }
  $("segments-total").textContent = Number.isFinite(distance + elevation)
    ? `Total: ${formatNumber(distance, 2)} km · ${formatNumber(elevation, 0)} m`
    : "";
}

function recalc(editedId) {
  clearInvalid();
  syncPowerPair(editedId);
  updateParamsSummary();
  updateSegmentsTotal();

  const calc = buildCalc();
  let result = calc;
  if (calc.ok) result = calc.run(calc.params);
  if (result.ok) renderResult(calc.kind, result);
  else showError(result.error);
  renderCompare(calc, result);

  renderLibraries();
  persist();
}

/* ---------- Tramos ---------- */

function segmentInput(index, key, value, unit) {
  const control = el("div", "control");
  if (key === "elevation") {
    const sign = el("button", "sign", "±");
    sign.type = "button";
    sign.setAttribute("aria-label", `Cambiar signo del desnivel del tramo ${index + 1}`);
    control.append(sign);
  }
  const input = el("input");
  input.id = `seg-${index}-${key}`;
  input.value = value;
  input.dataset.seg = String(index);
  input.dataset.key = key;
  input.setAttribute("inputmode", "decimal");
  input.setAttribute("enterkeyhint", "done");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  input.setAttribute("aria-label", `${key === "distance" ? "Distancia" : "Desnivel"} del tramo ${index + 1}`);
  control.append(input, el("span", "unit", unit));
  return control;
}

function renderSegments() {
  const list = $("segments");
  const items = state.segments.map((segment, index) => {
    const item = el("li");
    const remove = el("button", "remove", "×");
    remove.type = "button";
    remove.dataset.removeSeg = String(index);
    remove.disabled = state.segments.length <= 1;
    remove.setAttribute("aria-label", `Quitar el tramo ${index + 1}`);
    item.append(
      segmentInput(index, "distance", segment.distance, "km"),
      segmentInput(index, "elevation", segment.elevation, "m"),
      remove,
    );
    return item;
  });
  list.replaceChildren(...items);
  $("segment-add").disabled = state.segments.length >= 50;
}

/* ---------- Perfiles y puertos guardados ---------- */

function sameName(a, b) {
  return a.toLocaleLowerCase("es") === b.toLocaleLowerCase("es");
}

function currentProfileFields() {
  const fields = {};
  for (const id of PROFILE_FIELD_IDS) fields[id] = $(id).value;
  return fields;
}

function profileMatches(profile) {
  const current = currentProfileFields();
  return PROFILE_FIELD_IDS.every((id) => {
    const saved = profile.fields[id];
    if (saved == null) return true;
    if (id === "crr-preset") return saved === current[id];
    return parseDecimal(saved) === parseDecimal(current[id]);
  });
}

function currentClimbSegments() {
  if (state.puertoSub === "segments") return state.segments.map((segment) => ({ ...segment }));
  return [{ distance: $("puerto-distance").value, elevation: $("puerto-elevation").value }];
}

function climbMatches(climb) {
  const current = currentClimbSegments();
  if (state.puertoSub !== "segments") {
    const totals = climbTotals(climb);
    return (
      totals != null &&
      parseDecimal(current[0].distance) === totals.distance &&
      parseDecimal(current[0].elevation) === totals.elevation
    );
  }
  return (
    climb.segments.length === current.length &&
    climb.segments.every(
      (segment, index) =>
        parseDecimal(segment.distance) === parseDecimal(current[index].distance) &&
        parseDecimal(segment.elevation) === parseDecimal(current[index].elevation),
    )
  );
}

function climbTotals(climb) {
  let distance = 0;
  let elevation = 0;
  for (const segment of climb.segments) {
    distance += parseDecimal(segment.distance) ?? NaN;
    elevation += parseDecimal(segment.elevation) ?? NaN;
  }
  if (!Number.isFinite(distance + elevation)) return null;
  return { distance: Number(distance.toFixed(6)), elevation: Number(elevation.toFixed(6)) };
}

function fillSelect(select, placeholder, items, describe, matches) {
  const options = [el("option", null, placeholder)];
  options[0].value = "";
  let selected = "";
  for (const item of items) {
    const option = el("option", null, describe(item));
    option.value = item.name;
    options.push(option);
    if (!selected && matches(item)) selected = item.name;
  }
  select.replaceChildren(...options);
  select.value = selected;
  return selected;
}

function renderLibraries() {
  const profile = fillSelect($("profile-select"), "Sin perfil", state.profiles, (p) => p.name, profileMatches);
  $("profile-delete").disabled = !profile;
  const climb = fillSelect(
    $("climb-select"),
    state.climbs.length ? "Mis puertos" : "Mis puertos (vacío)",
    state.climbs,
    (c) => {
      const totals = climbTotals(c);
      const tramos = c.segments.length > 1 ? ` · ${c.segments.length} tramos` : "";
      return totals
        ? `${c.name} · ${formatPlain(totals.distance, 2)} km · ${formatPlain(totals.elevation, 0)} m${tramos}`
        : c.name;
    },
    climbMatches,
  );
  $("climb-delete").disabled = !climb;
}

function askName(message, suggestion) {
  const answer = window.prompt(message, suggestion);
  if (answer == null) return null;
  const name = answer.trim().replace(/\s+/g, " ").slice(0, 40);
  return name || null;
}

function upsert(list, item, what) {
  const index = list.findIndex((existing) => sameName(existing.name, item.name));
  if (index >= 0) {
    if (!window.confirm(`Ya hay ${what} «${list[index].name}». ¿Sustituirlo?`)) return false;
    list[index] = item;
    return true;
  }
  if (list.length >= 50) {
    toast(`Como mucho 50. Borra alguno antes de guardar.`);
    return false;
  }
  list.push(item);
  list.sort((a, b) => a.name.localeCompare(b.name, "es"));
  return true;
}

function saveProfile() {
  const current = $("profile-select").value;
  const name = askName("Nombre del perfil (por ejemplo «Carretera» o «Cabra»):", current);
  if (!name) return;
  if (!upsert(state.profiles, { name, fields: currentProfileFields() }, "un perfil")) return;
  recalc();
  toast(`Perfil «${name}» guardado`);
}

function loadProfile(name) {
  const profile = state.profiles.find((p) => p.name === name);
  if (!profile) return;
  writeFields(profile.fields);
  applyPreset(true);
  syncAllMirrors();
  recalc();
}

function deleteProfile() {
  const name = $("profile-select").value;
  if (!name || !window.confirm(`¿Borrar el perfil «${name}»?`)) return;
  state.profiles = state.profiles.filter((p) => p.name !== name);
  recalc();
}

function saveClimb() {
  const current = $("climb-select").value;
  const name = askName("Nombre del puerto:", current);
  if (!name) return;
  if (!upsert(state.climbs, { name, segments: currentClimbSegments() }, "un puerto")) return;
  recalc();
  toast(`Puerto «${name}» guardado`);
}

function loadClimb(name) {
  const climb = state.climbs.find((c) => c.name === name);
  if (!climb) return;
  state.segments = climb.segments.map((segment) => ({ ...segment }));
  const totals = climbTotals(climb);
  if (totals) {
    $("puerto-distance").value = formatPlain(totals.distance, 3);
    $("puerto-elevation").value = formatPlain(totals.elevation, 1);
  }
  // Un puerto con varios tramos se abre por tramos si ya estabas calculando con potencia.
  if (climb.segments.length > 1 && state.puertoSub === "power") state.puertoSub = "segments";
  renderSegments();
  applyChrome();
  recalc();
}

function deleteClimb() {
  const name = $("climb-select").value;
  if (!name || !window.confirm(`¿Borrar el puerto «${name}»?`)) return;
  state.climbs = state.climbs.filter((c) => c.name !== name);
  recalc();
}

/* ---------- Guardar, exportar, importar, compartir ---------- */

function persist() {
  const snapshot = collectState();
  const fingerprint = stateFingerprint(snapshot);
  if (fingerprint !== lastFingerprint) {
    if (lastFingerprint !== null && !quiet) state.updatedAt = Date.now();
    lastFingerprint = fingerprint;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...snapshot, updatedAt: state.updatedAt }));
  } catch {
    /* Modo privado: se calcula igual, sin guardar. */
  }
  renderSyncStatus();
}

function renderSyncStatus() {
  const { updatedAt, exportedAt } = state;
  const pending = updatedAt > exportedAt;
  let text;
  if (!exportedAt) {
    text = pending
      ? "Sin copia todavía. Exporta para guardarla en iCloud Drive."
      : "Sin exportar todavía.";
  } else if (pending) {
    text = `Hay cambios desde la última copia (${formatDate(exportedAt)}). Exporta para ponerla al día.`;
  } else {
    text = `Copia al día · exportada el ${formatDate(exportedAt)}.`;
  }
  $("sync-status").textContent = text;
  $("export").classList.toggle("pending", pending);
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 2600);
}

function download(text) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = EXPORT_FILE_NAME;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function exportData() {
  const now = Date.now();
  const text = JSON.stringify(buildExport(collectState(), now), null, 2);
  let shared = false;
  if (typeof File === "function" && navigator.canShare) {
    const file = new File([text], EXPORT_FILE_NAME, { type: "application/json" });
    if (navigator.canShare({ files: [file] })) {
      try {
        // En iOS abre la hoja de compartir: «Guardar en Archivos» → iCloud Drive.
        await navigator.share({ files: [file] });
        shared = true;
      } catch (error) {
        if (error?.name === "AbortError") return;
      }
    }
  }
  if (!shared) download(text);
  state.exportedAt = now;
  if (state.updatedAt > now) state.updatedAt = now;
  persist();
  toast(shared ? "Copia lista" : `Descargado ${EXPORT_FILE_NAME}`);
}

async function importFile(file) {
  if (!file) return;
  let text;
  try {
    text = await file.text();
  } catch {
    toast("No se pudo leer el archivo.");
    return;
  }
  const parsed = parseImport(text);
  if (!parsed.ok) {
    toast(parsed.error);
    return;
  }
  const incoming = parsed.state;
  const when = formatDate(incoming.exportedAt || incoming.updatedAt);
  let message = `¿Importar la copia${when ? ` del ${when}` : ""}? Sustituye los datos, perfiles y puertos de este dispositivo.`;
  const localPending = state.updatedAt > state.exportedAt;
  if (localPending && state.updatedAt > (incoming.exportedAt || incoming.updatedAt)) {
    message += `\n\nOjo: aquí hay cambios del ${formatDate(state.updatedAt)}, más recientes que la copia, que no has exportado.`;
  }
  if (!window.confirm(message)) return;
  const exportedAt = incoming.exportedAt || Date.now();
  applyState({ ...incoming, exportedAt, updatedAt: Math.min(incoming.updatedAt || exportedAt, exportedAt) });
  quiet = true;
  recalc();
  quiet = false;
  toast("Copia importada");
}

async function shareLink() {
  const url = `${location.origin}${location.pathname}#${encodeShareHash(collectState())}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Calculadora Ciclismo", url });
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Enlace copiado");
  } catch {
    window.prompt("Copia el enlace:", url);
  }
}

function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeState(JSON.parse(raw)) : defaultState();
  } catch {
    return defaultState();
  }
}

function resetAll() {
  // Restablece los cálculos, pero no borra perfiles, puertos guardados ni la fecha de la copia.
  const fresh = defaultState();
  applyState({
    ...fresh,
    profiles: state.profiles,
    climbs: state.climbs,
    updatedAt: state.updatedAt,
    exportedAt: state.exportedAt,
  });
  recalc();
}

/* ---------- Service worker y versiones nuevas ---------- */

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const status = $("sw-status");
  const showUpdate = () => {
    $("update-banner").hidden = false;
  };
  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) showUpdate();
    hadController = true;
    status.textContent = "Disponible sin conexión. Los cálculos se quedan en el teléfono.";
  });
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "update-available") showUpdate();
  });
  navigator.serviceWorker
    .register("./sw.js")
    .then((registration) => {
      if (registration.active) status.textContent = "Disponible sin conexión. Los cálculos se quedan en el teléfono.";
      let lastCheck = Date.now();
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible" || Date.now() - lastCheck < 60_000) return;
        lastCheck = Date.now();
        registration.update().catch(() => {});
        navigator.serviceWorker.controller?.postMessage({ type: "check-update" });
      });
    })
    .catch(() => {
      /* La calculadora sigue funcionando online. */
    });
  $("update-reload").addEventListener("click", () => location.reload());
}

/* ---------- Eventos ---------- */

function toggleSign(input) {
  const value = input.value.trim();
  if (value.startsWith("-")) input.value = value.slice(1);
  else if (value.startsWith("+")) input.value = `-${value.slice(1)}`;
  else input.value = `-${value}`;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function init() {
  let initial = readStored();
  const shared = decodeShareHash(location.hash, initial);
  if (shared) {
    initial = { ...shared, updatedAt: Date.now() };
    history.replaceState(null, "", `${location.pathname}${location.search}`);
  }
  applyState(initial);
  quiet = !shared;
  recalc();
  quiet = false;
  if (shared) toast("Cargado el cálculo del enlace");

  document.body.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
    if (target.dataset.seg != null) {
      const segment = state.segments[Number(target.dataset.seg)];
      if (segment) segment[target.dataset.key] = target.value;
      recalc();
      return;
    }
    if (!target.id || target.type === "file" || target.id === "climb-select" || target.id === "profile-select") return;
    copyMirrors(target.id);
    if (target.id === "crr-preset") applyPreset(true);
    recalc(target.id);
  });

  document.body.addEventListener("change", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.id === "crr-preset") {
      applyPreset(true);
      recalc(target.id);
    } else if (target.id === "profile-select" && target.value) {
      loadProfile(target.value);
    } else if (target.id === "climb-select" && target.value) {
      loadClimb(target.value);
    }
  });

  document.body.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (!target || target.disabled) return;
    if (target.classList.contains("sign")) {
      const input = target.dataset.signFor ? $(target.dataset.signFor) : target.parentElement.querySelector("input");
      if (input && !input.disabled) toggleSign(input);
    } else if (target.dataset.removeSeg != null) {
      if (state.segments.length <= 1) return;
      state.segments.splice(Number(target.dataset.removeSeg), 1);
      renderSegments();
      recalc();
    }
  });

  for (const button of document.querySelectorAll(".tab")) {
    button.addEventListener("click", () => {
      state.mode = button.dataset.mode;
      applyChrome();
      recalc();
    });
  }
  for (const button of document.querySelectorAll("[data-sub]")) {
    button.addEventListener("click", () => {
      state.puertoSub = button.dataset.sub;
      applyChrome();
      recalc();
    });
  }
  for (const button of document.querySelectorAll("[data-kind]")) {
    button.addEventListener("click", () => {
      state.puertoKind = button.dataset.kind;
      applyChrome();
      recalc();
    });
  }

  $("segment-add").addEventListener("click", () => {
    const last = state.segments.at(-1) ?? { distance: "1", elevation: "50" };
    state.segments.push({ ...last });
    renderSegments();
    recalc();
    $(`seg-${state.segments.length - 1}-distance`).focus();
  });
  $("compare-clear").addEventListener("click", () => {
    for (const id of COMPARE_FIELD_IDS) $(id).value = "";
    recalc();
  });
  $("profile-save").addEventListener("click", saveProfile);
  $("profile-delete").addEventListener("click", deleteProfile);
  $("climb-save").addEventListener("click", saveClimb);
  $("climb-delete").addEventListener("click", deleteClimb);
  $("export").addEventListener("click", exportData);
  $("import").addEventListener("click", () => $("import-file").click());
  $("import-file").addEventListener("change", async (event) => {
    const input = event.target;
    await importFile(input.files?.[0]);
    input.value = "";
  });
  $("share").addEventListener("click", shareLink);
  $("reset").addEventListener("click", resetAll);
  registerServiceWorker();
}

init();
