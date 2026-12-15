import {
  CRR_PRESETS,
  cdaFromPowerAndSpeed,
  climbFromPower,
  climbFromTime,
  formatDuration,
  parseDecimal,
  parseDuration,
  powerFromSpeed,
  speedFromPower,
  standardAtmosphere,
} from "./physics.js";

const STORAGE_KEY = "calculadora-ciclismo";

const FIELD_IDS = [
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
];

const MIRRORS = [
  ["mass-rider", "puerto-mass-rider"],
  ["mass-bike", "puerto-mass-bike"],
  ["cda", "p2v-cda"],
];

const DEFAULTS = {
  mode: "puerto",
  puertoSub: "power",
  puertoKind: "power",
  fields: {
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
    cda: "0.25",
    crr: "0.00363",
    "crr-preset": "gp5000",
  },
};

const $ = (id) => document.getElementById(id);

let mode = DEFAULTS.mode;
let puertoSub = DEFAULTS.puertoSub;
let puertoKind = DEFAULTS.puertoKind;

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

function copyMirrors(fromId) {
  for (const [canonical, mirror] of MIRRORS) {
    if (fromId === canonical) $(mirror).value = $(canonical).value;
    if (fromId === mirror) $(canonical).value = $(mirror).value;
  }
}

function syncAllMirrors() {
  for (const [canonical, mirror] of MIRRORS) {
    $(mirror).value = $(canonical).value;
  }
}

function applyPreset(overwrite) {
  const select = $("crr-preset");
  const input = $("crr");
  const known = CRR_PRESETS.find((preset) => preset.id === select.value);
  if (known) {
    if (overwrite) input.value = String(known.crr);
    input.readOnly = true;
    input.tabIndex = -1;
  } else {
    input.readOnly = false;
    input.tabIndex = 0;
  }
}

function applyChrome() {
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
}

function clearInvalid() {
  for (const node of document.querySelectorAll(".is-invalid")) node.classList.remove("is-invalid");
}

function markInvalid(id) {
  const field = $(id);
  if (!field) return;
  const control = field.closest(".control");
  if (control) control.classList.add("is-invalid");
}

function showError(message) {
  const root = $("result");
  root.replaceChildren();
  const p = document.createElement("p");
  p.className = "error";
  p.textContent = message;
  root.append(p);
}

function stat(label, value) {
  const wrap = document.createElement("div");
  const dt = document.createElement("span");
  dt.className = "stat-label";
  dt.textContent = label;
  const dd = document.createElement("span");
  dd.className = "stat-value";
  dd.textContent = value;
  wrap.append(dt, dd);
  return wrap;
}

function hero(label, value, unit) {
  const block = document.createElement("div");
  const p = document.createElement("p");
  p.className = "hero-label";
  p.textContent = label;
  const line = document.createElement("div");
  line.className = "hero-line";
  const strong = document.createElement("span");
  strong.className = "hero-value";
  strong.textContent = value;
  const suffix = document.createElement("span");
  suffix.className = "hero-unit";
  suffix.textContent = unit;
  line.append(strong, suffix);
  block.append(p, line);
  return block;
}

function breakdown(result) {
  const wrap = document.createElement("div");
  const parts = [
    ["Rodadura", result.Proll, "roll"],
    ["Gravedad", result.Pgrav, "grav"],
    ["Aero", result.Paero, "aero"],
  ];
  const positive = parts.every(([, value]) => value >= -0.05);
  if (positive) {
    const total = parts.reduce((sum, [, value]) => sum + Math.max(0, value), 0);
    if (total > 0) {
      const bar = document.createElement("div");
      bar.className = "stack";
      bar.setAttribute("aria-hidden", "true");
      for (const [, value, key] of parts) {
        const seg = document.createElement("span");
        seg.className = key;
        seg.style.flex = String(Math.max(0, value) / total);
        bar.append(seg);
      }
      wrap.append(bar);
    }
  }
  const list = document.createElement("ul");
  list.className = "legend";
  for (const [label, value, key] of parts) {
    const item = document.createElement("li");
    const swatch = document.createElement("span");
    swatch.className = `swatch ${key}`;
    swatch.setAttribute("aria-hidden", "true");
    item.append(swatch, document.createTextNode(`${label} ${formatWatts(value)} W`));
    list.append(item);
  }
  wrap.append(list);
  const note = document.createElement("p");
  note.className = "note";
  const loss = result.Prider - result.Pwheel;
  note.textContent = `En rueda ${formatWatts(result.Pwheel)} W · pérdidas ${formatWatts(loss)} W`;
  wrap.append(note);
  return wrap;
}

function renderResult(nodeList) {
  const root = $("result");
  root.replaceChildren(...nodeList);
}

function updateAir(altitude) {
  const chip = $("air-chip");
  const line = $("air-line");
  let text = "ρ —";
  let sentence = "Densidad del aire: —";
  if (typeof altitude === "number" && altitude >= -500 && altitude <= 11000) {
    const air = standardAtmosphere(altitude);
    if (air) {
      const formatted = formatNumber(air.rho, 3);
      text = `ρ ${formatted}`;
      sentence = `Densidad del aire: ${formatted} kg/m³ · ${formatNumber(air.T, 1)} K · ${formatNumber(air.p / 100, 0)} hPa`;
    }
  }
  chip.textContent = text;
  line.textContent = sentence;
}

function readRequired(id) {
  const value = parseDecimal($(id).value);
  if (value == null) {
    markInvalid(id);
    return { ok: false };
  }
  return { ok: true, value };
}

function environmentFromFields(ids) {
  const values = {};
  let missing = false;
  for (const id of ids) {
    const read = readRequired(id);
    if (!read.ok) missing = true;
    else values[id] = read.value;
  }
  if (missing) {
    return {
      ok: false,
      error: "Revisa los campos marcados: hace falta un número. La coma decimal también vale.",
    };
  }
  return { ok: true, values };
}

function syncPowerPair(editedId) {
  const rider = parseDecimal($("mass-rider").value);
  if (!(rider > 0)) return;
  if (puertoKind === "power" && editedId !== "puerto-wkg") {
    const power = parseDecimal($("puerto-power").value);
    if (power != null) $("puerto-wkg").value = formatNumber(power / rider, 3);
  } else if (puertoKind === "wkg" && editedId !== "puerto-power") {
    const wkg = parseDecimal($("puerto-wkg").value);
    if (wkg != null) $("puerto-power").value = formatWatts(wkg * rider);
  }
}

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

function recalc(editedId) {
  clearInvalid();
  syncPowerPair(editedId);
  const altitude = parseDecimal($("altitude").value);
  updateAir(altitude);

  if (mode === "puerto") renderPuerto();
  else if (mode === "v2p") renderSpeedToPower();
  else if (mode === "p2v") renderPowerToSpeed();
  else renderCda();

  persist();
}

function renderPuerto() {
  const needed = ["puerto-distance", "puerto-elevation", "mass-rider", "mass-bike", "altitude", "wind", "eta", "crr", "cda"];
  if (puertoSub === "power") needed.push(puertoKind === "power" ? "puerto-power" : "puerto-wkg");
  const env = environmentFromFields(needed);
  if (!env.ok) {
    showError(env.error);
    return;
  }
  const v = env.values;
  const common = {
    ...sharedParams(v),
    distanceKm: v["puerto-distance"],
    elevationM: v["puerto-elevation"],
    cda: v.cda,
  };
  let result;
  if (puertoSub === "time") {
    const seconds = parseDuration($("puerto-time").value);
    if (seconds == null) {
      markInvalid("puerto-time");
      showError("El tiempo tiene que ir en mm:ss o h:mm:ss. Por ejemplo 54:02 o 1:12:00.");
      return;
    }
    result = climbFromTime({ ...common, timeSeconds: seconds });
  } else {
    const powerW = puertoKind === "wkg" ? v["puerto-wkg"] * v["mass-rider"] : v["puerto-power"];
    result = climbFromPower({ ...common, powerW });
  }
  if (!result.ok) {
    showError(result.error);
    return;
  }
  const grid = document.createElement("div");
  grid.className = "stats";
  if (puertoSub === "power") {
    grid.append(
      stat("Tiempo", formatDuration(result.timeSeconds)),
      stat("VAM", `${formatNumber(result.vam, 0)} m/h`),
      stat("Pendiente", `${formatNumber(result.gradePercent, 2)} %`),
      stat("W/kg", formatNumber(result.wkg, 3)),
      stat("Potencia", `${formatWatts(result.powerW)} W`),
    );
    renderResult([
      hero("Velocidad", formatNumber(result.vKmh, 2), "km/h"),
      grid,
    ]);
  } else {
    grid.append(
      stat("W/kg", formatNumber(result.wkg, 3)),
      stat("Velocidad", `${formatNumber(result.vKmh, 2)} km/h`),
      stat("Tiempo", formatDuration(result.timeSeconds)),
      stat("VAM", `${formatNumber(result.vam, 0)} m/h`),
      stat("Pendiente", `${formatNumber(result.gradePercent, 2)} %`),
    );
    renderResult([hero("Potencia", formatWatts(result.powerW), "W"), grid]);
  }
}

function renderSpeedToPower() {
  const env = environmentFromFields(["v2p-speed", "mass-rider", "mass-bike", "altitude", "grade", "wind", "eta", "crr", "cda"]);
  if (!env.ok) {
    showError(env.error);
    return;
  }
  const v = env.values;
  const result = powerFromSpeed({
    ...sharedParams(v),
    gradePercent: v.grade,
    cda: v.cda,
    vKmh: v["v2p-speed"],
  });
  if (!result.ok) {
    showError(result.error);
    return;
  }
  const grid = document.createElement("div");
  grid.className = "stats";
  grid.append(stat("W/kg", formatNumber(result.wkg, 3)), stat("En rueda", `${formatWatts(result.Pwheel)} W`));
  const nodes = [hero("Potencia", formatWatts(result.Prider), "W"), breakdown(result), grid];
  if (result.Prider < 0) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "Potencia negativa: a esta velocidad la pendiente o el viento empujan y habría que frenar.";
    nodes.push(note);
  }
  renderResult(nodes);
}

function renderPowerToSpeed() {
  const env = environmentFromFields(["p2v-power", "mass-rider", "mass-bike", "altitude", "grade", "wind", "eta", "crr", "cda"]);
  if (!env.ok) {
    showError(env.error);
    return;
  }
  const v = env.values;
  const result = speedFromPower({
    ...sharedParams(v),
    gradePercent: v.grade,
    cda: v.cda,
    powerW: v["p2v-power"],
  });
  if (!result.ok) {
    showError(result.error);
    return;
  }
  const grid = document.createElement("div");
  grid.className = "stats";
  grid.append(stat("W/kg", formatNumber(result.wkg, 3)), stat("Potencia", `${formatWatts(result.powerW)} W`));
  renderResult([hero("Velocidad", formatNumber(result.vKmh, 2), "km/h"), grid]);
}

function renderCda() {
  const env = environmentFromFields(["cda-power", "cda-speed", "mass-rider", "mass-bike", "altitude", "grade", "wind", "eta", "crr"]);
  if (!env.ok) {
    showError(env.error);
    return;
  }
  const v = env.values;
  const result = cdaFromPowerAndSpeed({
    ...sharedParams(v),
    gradePercent: v.grade,
    powerW: v["cda-power"],
    vKmh: v["cda-speed"],
  });
  if (!result.ok) {
    showError(result.error);
    return;
  }
  const grid = document.createElement("div");
  grid.className = "stats";
  grid.append(
    stat("W/kg", formatNumber(result.wkg, 3)),
    stat("Potencia", `${formatWatts(result.powerW)} W`),
    stat("Velocidad", `${formatNumber(result.vKmh, 2)} km/h`),
  );
  renderResult([hero("CdA", formatNumber(result.cda, 3), "m²"), grid]);
}

function persist() {
  try {
    const fields = {};
    for (const id of FIELD_IDS) fields[id] = $(id).value;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ mode, puertoSub, puertoKind, fields }));
  } catch {
    /* Modo privado: se calcula igual, sin guardar. */
  }
}

function restore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved && typeof saved === "object") {
      if (["puerto", "v2p", "p2v", "cda"].includes(saved.mode)) mode = saved.mode;
      if (saved.puertoSub === "power" || saved.puertoSub === "time") puertoSub = saved.puertoSub;
      if (saved.puertoKind === "power" || saved.puertoKind === "wkg") puertoKind = saved.puertoKind;
      if (saved.fields && typeof saved.fields === "object") {
        for (const id of FIELD_IDS) {
          if (typeof saved.fields[id] === "string") $(id).value = saved.fields[id];
        }
      }
    }
  } catch {
    /* Si el guardado está corrupto, seguimos con lo que hay en la página. */
  }
}

function resetAll() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* igual */
  }
  mode = DEFAULTS.mode;
  puertoSub = DEFAULTS.puertoSub;
  puertoKind = DEFAULTS.puertoKind;
  for (const [id, value] of Object.entries(DEFAULTS.fields)) $(id).value = value;
  applyPreset(true);
  syncAllMirrors();
  applyChrome();
  recalc();
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js").then((registration) => {
    const status = $("sw-status");
    const mark = () => {
      if (status) status.textContent = "Disponible sin conexión. Los cálculos se quedan en el teléfono.";
    };
    if (registration.active) mark();
    navigator.serviceWorker.addEventListener("controllerchange", mark);
  }).catch(() => {
    /* La calculadora sigue funcionando online. */
  });
}

function init() {
  restore();
  applyPreset(true);
  syncAllMirrors();
  applyChrome();
  recalc();

  document.body.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.id) return;
    copyMirrors(target.id);
    if (target.id === "crr-preset") applyPreset(true);
    recalc(target.id);
  });

  document.body.addEventListener("change", (event) => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.id === "crr-preset") {
      applyPreset(true);
      recalc(target.id);
    }
  });

  for (const button of document.querySelectorAll(".tab")) {
    button.addEventListener("click", () => {
      mode = button.dataset.mode;
      applyChrome();
      recalc();
    });
  }
  for (const button of document.querySelectorAll("[data-sub]")) {
    button.addEventListener("click", () => {
      puertoSub = button.dataset.sub;
      applyChrome();
      recalc();
    });
  }
  for (const button of document.querySelectorAll("[data-kind]")) {
    button.addEventListener("click", () => {
      puertoKind = button.dataset.kind;
      applyChrome();
      recalc();
    });
  }
  $("reset").addEventListener("click", resetAll);
  registerServiceWorker();
}

init();
