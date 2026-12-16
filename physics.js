/**
 * Modelo de potencia en ciclismo.
 *
 * Port de las hojas «Aero calculator» y «Sheet2» del Excel, con una
 * corrección deliberada: la atmósfera es la estándar de la troposfera.
 * La hoja calculaba temperatura y presión con LN(altitud) y, además,
 * dividía la densidad por 8,32558 mientras la presión usaba 8,31447.
 *
 * g = 9,81 m/s², como en la hoja.
 * Las entradas de velocidad van en km/h y se pasan a m/s al operar.
 *
 * Convención de viento: positivo = viento en contra.
 * v_aire = v_suelo + v_en_contra.
 * (En el Excel, vw se restaba de v, así que un vw positivo allí
 * reducía el arrastre: era viento a favor.)
 *
 * F_rodadura = crr * m * g * cos(atan(pendiente))
 * F_gravedad = m * g * sin(atan(pendiente))
 * F_aero     = 0,5 * ρ * CdA * v_aire * |v_aire|
 * P_rueda    = (F_rodadura + F_gravedad + F_aero) * v_suelo
 * P_ciclista = P_rueda / (1 - η/100)
 */

export const G = 9.81;

const MOLAR_MASS = 0.0289644;
const GAS_CONSTANT = 8.31447;
const LAPSE = 0.0065;
const T0 = 288.15;
const P0 = 101325;
const MAX_SOLVER_KMH = 400;

export const CRR_PRESETS = [
  { id: "ordu-dk", label: "Ordu DK", crr: 0.00561 },
  { id: "ordu-eus", label: "Ordu EUS", crr: 0.0057 },
  { id: "gp5000", label: "GP5000", crr: 0.00363 },
  { id: "gp5000-tt", label: "GP5000 TT", crr: 0.00252 },
];

export function standardAtmosphere(altitudeM) {
  const T = T0 - LAPSE * altitudeM;
  const ratio = 1 - (LAPSE * altitudeM) / T0;
  if (!(T > 0) || !(ratio > 0)) return null;
  const exponent = (G * MOLAR_MASS) / (GAS_CONSTANT * LAPSE);
  const p = P0 * ratio ** exponent;
  const rho = (p * MOLAR_MASS) / (GAS_CONSTANT * T);
  if (!Number.isFinite(T) || !Number.isFinite(p) || !Number.isFinite(rho) || !(rho > 0)) {
    return null;
  }
  return { T, p, rho };
}

/** Pendiente en % a partir de distancia (km) y desnivel (m). Igual que la hoja: elev/d/1000*100. */
export function gradePercentFromClimb(distanceKm, elevationM) {
  return (elevationM / distanceKm / 1000) * 100;
}

export function parseDecimal(text) {
  if (typeof text !== "string") text = String(text ?? "");
  const t = text.trim().replace(/\s/g, "").replace(",", ".");
  if (t === "") return null;
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Acepta mm:ss o h:mm:ss. Devuelve segundos, o null si no se entiende. */
export function parseDuration(text) {
  if (typeof text !== "string") return null;
  const t = text.trim();
  if (!t) return null;
  const parts = t.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  if (parts.some((part) => !/^\d+(\.\d+)?$/.test(part.trim()))) return null;
  const nums = parts.map((part) => Number(part));
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (nums.length === 2) {
    minutes = nums[0];
    seconds = nums[1];
  } else {
    hours = nums[0];
    minutes = nums[1];
    seconds = nums[2];
  }
  // En mm:ss los minutos pueden pasar de 59 (90:00 = hora y media).
  // En h:mm:ss los minutos y los segundos van de 0 a 59.
  if (seconds >= 60 || hours > 999) return null;
  if (nums.length === 3 && minutes >= 60) return null;
  const total = hours * 3600 + minutes * 60 + seconds;
  if (!(total > 0) || !Number.isFinite(total)) return null;
  return total;
}

/** Segundos → h:mm:ss, redondeando al segundo más cercano. */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const rounded = Math.round(seconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function fail(error) {
  return { ok: false, error };
}

function resolveRho(params) {
  if (params.rho != null) {
    if (typeof params.rho !== "number" || !Number.isFinite(params.rho) || !(params.rho > 0)) {
      return fail("La densidad del aire no es válida.");
    }
    return { ok: true, rho: params.rho, atmosphere: null };
  }
  const altitude = params.altitudeM;
  if (typeof altitude !== "number" || !Number.isFinite(altitude)) {
    return fail("Introduce la altitud en metros.");
  }
  if (altitude < -500 || altitude > 11000) {
    return fail(
      "La altitud tiene que estar entre −500 y 11 000 m. Más arriba la atmósfera cambia y este modelo ya no vale.",
    );
  }
  const atmosphere = standardAtmosphere(altitude);
  if (!atmosphere) return fail("No se pudo calcular la densidad del aire a esa altitud.");
  return { ok: true, rho: atmosphere.rho, atmosphere };
}

function masses(params) {
  const rider = params.riderMassKg;
  const bike = params.bikeMassKg;
  if (typeof rider !== "number" || !Number.isFinite(rider) || rider <= 0 || rider > 300) {
    return fail("La masa del ciclista tiene que ser mayor que 0 y como mucho 300 kg.");
  }
  if (typeof bike !== "number" || !Number.isFinite(bike) || bike < 0 || bike > 50) {
    return fail("La masa de la bici tiene que estar entre 0 y 50 kg.");
  }
  return { ok: true, rider, bike, total: rider + bike };
}

function drivetrain(params, { requireCda = true } = {}) {
  const { crr, etaPercent: eta, gradePercent: grade, windHeadKmh: wind } = params;
  if (typeof crr !== "number" || !Number.isFinite(crr) || crr < 0 || crr > 0.2) {
    return fail("El Crr tiene que ser un tanto por uno entre 0 y 0,2 (por ejemplo 0,00363).");
  }
  let cda = 0;
  if (requireCda) {
    cda = params.cda;
    if (typeof cda !== "number" || !Number.isFinite(cda) || cda < 0 || cda > 2) {
      return fail("El CdA tiene que estar entre 0 y 2 m².");
    }
  }
  if (typeof eta !== "number" || !Number.isFinite(eta) || eta < 0 || eta >= 100) {
    return fail("Las pérdidas de transmisión tienen que estar entre 0 % y menos de 100 %.");
  }
  if (typeof grade !== "number" || !Number.isFinite(grade) || grade < -100 || grade > 100) {
    return fail("La pendiente tiene que estar entre −100 % y 100 %.");
  }
  if (typeof wind !== "number" || !Number.isFinite(wind) || wind < -150 || wind > 150) {
    return fail("El viento tiene que estar entre −150 y 150 km/h. Positivo es en contra.");
  }
  return { ok: true, crr, cda, eta, grade, wind, loss: 1 - eta / 100 };
}

function components(vKmh, total, crr, grade, rho, cda, windHeadKmh) {
  const v = vKmh / 3.6;
  const vAir = v + windHeadKmh / 3.6;
  const theta = Math.atan(grade / 100);
  const Froll = crr * total * G * Math.cos(theta);
  const Fgrav = total * G * Math.sin(theta);
  const Faero = 0.5 * rho * cda * vAir * Math.abs(vAir);
  const Proll = Froll * v;
  const Pgrav = Fgrav * v;
  const Paero = Faero * v;
  return { vMs: v, vAir, Froll, Fgrav, Faero, Proll, Pgrav, Paero, Pwheel: Proll + Pgrav + Paero };
}

function finitePower(comp) {
  return [comp.Proll, comp.Pgrav, comp.Paero, comp.Pwheel, comp.Froll, comp.Fgrav, comp.Faero].every(
    (value) => Number.isFinite(value),
  );
}

/**
 * Bisección sobre P_rueda(v) − objetivo.
 * Se queda con el último cruce de negativo a positivo: es el equilibrio
 * estable (si vas más rápido, hace falta más potencia). Cubre viento
 * a favor mayor que la velocidad y pendientes fuertes, donde el
 * polinomio del Excel (sin valor absoluto) no vale.
 */
function solveSpeedKmh(targetWheel, env) {
  if (!(env.cda > 0)) {
    const theta = Math.atan(env.grade / 100);
    const constantForce =
      env.crr * env.total * G * Math.cos(theta) + env.total * G * Math.sin(theta);
    if (Math.abs(constantForce) < 1e-9) return null;
  }

  const f = (vKmh) =>
    components(vKmh, env.total, env.crr, env.grade, env.rho, env.cda, env.wind).Pwheel - targetWheel;

  let prevV = 0;
  let prevF = f(0);
  if (!Number.isFinite(prevF)) return null;
  let bracket = null;
  for (let v = 0.25; v <= MAX_SOLVER_KMH; v += 0.25) {
    const fv = f(v);
    if (!Number.isFinite(fv)) return null;
    if (prevF < 0 && fv >= 0) bracket = [prevV, v];
    prevV = v;
    prevF = fv;
  }
  if (!bracket) {
    if (Math.abs(targetWheel) <= 1e-6 && f(0.01) > 0) return 0;
    return null;
  }

  let [lo, hi] = bracket;
  for (let i = 0; i < 70; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (!Number.isFinite(fm)) return null;
    if (fm < 0) lo = mid;
    else hi = mid;
  }
  const speed = (lo + hi) / 2;
  return Number.isFinite(speed) ? speed : null;
}

export function powerFromSpeed(params) {
  const mass = masses(params);
  if (!mass.ok) return mass;
  const drive = drivetrain(params);
  if (!drive.ok) return drive;
  const air = resolveRho(params);
  if (!air.ok) return air;
  const vKmh = params.vKmh;
  if (typeof vKmh !== "number" || !Number.isFinite(vKmh) || vKmh <= 0 || vKmh > 250) {
    return fail("La velocidad tiene que ser mayor que 0 y como mucho 250 km/h.");
  }
  const comp = components(vKmh, mass.total, drive.crr, drive.grade, air.rho, drive.cda, drive.wind);
  if (!finitePower(comp)) return fail("No se pudo calcular la potencia con estos datos.");
  const Prider = comp.Pwheel / drive.loss;
  if (!Number.isFinite(Prider)) return fail("No se pudo calcular la potencia con estos datos.");
  return {
    ok: true,
    vKmh,
    rho: air.rho,
    atmosphere: air.atmosphere,
    ...comp,
    Prider,
    wkg: Prider / mass.rider,
  };
}

export function speedFromPower(params) {
  const mass = masses(params);
  if (!mass.ok) return mass;
  const drive = drivetrain(params);
  if (!drive.ok) return drive;
  const air = resolveRho(params);
  if (!air.ok) return air;
  const powerW = params.powerW;
  if (typeof powerW !== "number" || !Number.isFinite(powerW) || powerW < 0 || powerW > 5000) {
    return fail("La potencia tiene que estar entre 0 y 5000 W.");
  }
  const vKmh = solveSpeedKmh(powerW * drive.loss, {
    total: mass.total,
    crr: drive.crr,
    grade: drive.grade,
    rho: air.rho,
    cda: drive.cda,
    wind: drive.wind,
  });
  if (vKmh == null) {
    return fail("No hay una velocidad estable con estos datos. Revisa pendiente, viento, CdA y Crr.");
  }
  const comp = components(vKmh, mass.total, drive.crr, drive.grade, air.rho, drive.cda, drive.wind);
  if (!finitePower(comp) || !Number.isFinite(vKmh)) {
    return fail("No se pudo calcular la velocidad con estos datos.");
  }
  return {
    ok: true,
    vKmh,
    rho: air.rho,
    atmosphere: air.atmosphere,
    powerW,
    wkg: powerW / mass.rider,
    ...comp,
    Prider: powerW,
  };
}

export function cdaFromPowerAndSpeed(params) {
  const mass = masses(params);
  if (!mass.ok) return mass;
  const drive = drivetrain(params, { requireCda: false });
  if (!drive.ok) return drive;
  const air = resolveRho(params);
  if (!air.ok) return air;
  const powerW = params.powerW;
  const vKmh = params.vKmh;
  if (typeof powerW !== "number" || !Number.isFinite(powerW) || powerW < 0 || powerW > 5000) {
    return fail("La potencia tiene que estar entre 0 y 5000 W.");
  }
  if (typeof vKmh !== "number" || !Number.isFinite(vKmh) || vKmh <= 0 || vKmh > 250) {
    return fail("La velocidad tiene que ser mayor que 0 y como mucho 250 km/h.");
  }
  const v = vKmh / 3.6;
  const vAir = v + drive.wind / 3.6;
  const dynamic = vAir * Math.abs(vAir);
  if (!(Math.abs(dynamic) > 1e-8)) {
    return fail("La velocidad respecto al aire es casi cero, así que el CdA no se puede distinguir.");
  }
  const theta = Math.atan(drive.grade / 100);
  const Froll = drive.crr * mass.total * G * Math.cos(theta);
  const Fgrav = mass.total * G * Math.sin(theta);
  const Pwheel = powerW * drive.loss;
  const cda = (Pwheel / v - Froll - Fgrav) / (0.5 * air.rho * dynamic);
  if (!Number.isFinite(cda)) return fail("No se pudo calcular el CdA con estos datos.");
  if (cda < -1e-6) {
    return fail(
      "Sale un CdA negativo: a esa velocidad la rodadura y la gravedad ya piden más potencia de la que has puesto.",
    );
  }
  if (cda > 2) return fail("El CdA sale por encima de 2 m². Revisa potencia, velocidad y viento.");
  return {
    ok: true,
    cda: Math.max(0, cda),
    rho: air.rho,
    atmosphere: air.atmosphere,
    Pwheel,
    Froll,
    Fgrav,
    wkg: powerW / mass.rider,
    powerW,
    vKmh,
  };
}

function climbContext(params) {
  const { distanceKm, elevationM } = params;
  if (typeof distanceKm !== "number" || !Number.isFinite(distanceKm) || distanceKm <= 0 || distanceKm > 1000) {
    return fail("La distancia tiene que ser mayor que 0 y como mucho 1000 km.");
  }
  if (typeof elevationM !== "number" || !Number.isFinite(elevationM) || Math.abs(elevationM) > 15000) {
    return fail("El desnivel tiene que estar entre −15 000 y 15 000 m.");
  }
  const gradePercent = gradePercentFromClimb(distanceKm, elevationM);
  if (!Number.isFinite(gradePercent) || gradePercent < -100 || gradePercent > 100) {
    return fail("Esa distancia y ese desnivel dan una pendiente fuera de −100 % a 100 %.");
  }
  return { ok: true, distanceKm, elevationM, gradePercent };
}

export function climbFromPower(params) {
  const climb = climbContext(params);
  if (!climb.ok) return climb;
  const speed = speedFromPower({ ...params, gradePercent: climb.gradePercent });
  if (!speed.ok) return speed;
  if (!(speed.vKmh > 0)) {
    return fail("Con esta potencia la velocidad sale nula: no da para moverse en esta pendiente.");
  }
  const timeSeconds = (climb.distanceKm / speed.vKmh) * 3600;
  const vam = climb.elevationM / (timeSeconds / 3600);
  if (!Number.isFinite(timeSeconds) || !Number.isFinite(vam)) {
    return fail("No se pudo calcular el tiempo de subida.");
  }
  return {
    ok: true,
    distanceKm: climb.distanceKm,
    elevationM: climb.elevationM,
    gradePercent: climb.gradePercent,
    vKmh: speed.vKmh,
    timeSeconds,
    vam,
    powerW: speed.powerW,
    wkg: speed.wkg,
    rho: speed.rho,
    atmosphere: speed.atmosphere,
    Proll: speed.Proll,
    Pgrav: speed.Pgrav,
    Paero: speed.Paero,
    Pwheel: speed.Pwheel,
  };
}

export function climbFromTime(params) {
  const climb = climbContext(params);
  if (!climb.ok) return climb;
  const { timeSeconds } = params;
  if (typeof timeSeconds !== "number" || !Number.isFinite(timeSeconds) || timeSeconds <= 0 || timeSeconds > 3600 * 200) {
    return fail("El tiempo tiene que ser mayor que cero y menor de 200 h. Usa mm:ss o h:mm:ss.");
  }
  const vKmh = climb.distanceKm / (timeSeconds / 3600);
  if (!(vKmh > 0) || vKmh > 250) {
    return fail("Ese tiempo implica una velocidad fuera de lo calculable (0 a 250 km/h).");
  }
  const power = powerFromSpeed({ ...params, gradePercent: climb.gradePercent, vKmh });
  if (!power.ok) return power;
  if (!(power.Prider >= 0)) {
    return fail(
      "Para ese tiempo la potencia sale negativa: la pendiente o el viento ya empujan y habría que frenar.",
    );
  }
  if (power.Prider > 5000) return fail("Harían falta más de 5000 W para ese tiempo.");
  const vam = climb.elevationM / (timeSeconds / 3600);
  if (!Number.isFinite(vam)) return fail("No se pudo calcular el VAM.");
  return {
    ok: true,
    distanceKm: climb.distanceKm,
    elevationM: climb.elevationM,
    gradePercent: climb.gradePercent,
    vKmh,
    timeSeconds,
    vam,
    powerW: power.Prider,
    wkg: power.wkg,
    rho: power.rho,
    atmosphere: power.atmosphere,
    Proll: power.Proll,
    Pgrav: power.Pgrav,
    Paero: power.Paero,
    Pwheel: power.Pwheel,
  };
}

/**
 * Puerto por tramos a potencia constante.
 * Cada tramo se resuelve con su propia pendiente; el tiempo total es la
 * suma. Las potencias de rodadura, gravedad y aero son medias ponderadas
 * por el tiempo de cada tramo (energía / tiempo).
 * Además devuelve el tiempo que saldría con la pendiente media, para ver
 * cuánto engaña la media en un puerto irregular.
 */
export function climbSegmentsFromPower(params) {
  const { segments } = params;
  if (!Array.isArray(segments) || segments.length === 0) return fail("Añade al menos un tramo.");
  if (segments.length > 50) return fail("Como mucho 50 tramos.");
  const rows = [];
  let distanceKm = 0;
  let elevationM = 0;
  let timeSeconds = 0;
  const energy = { Proll: 0, Pgrav: 0, Paero: 0, Pwheel: 0 };
  let first = null;
  for (const [index, segment] of segments.entries()) {
    const result = climbFromPower({
      ...params,
      distanceKm: segment?.distanceKm,
      elevationM: segment?.elevationM,
    });
    if (!result.ok) return fail(`Tramo ${index + 1}: ${result.error}`);
    first ??= result;
    rows.push({
      distanceKm: result.distanceKm,
      elevationM: result.elevationM,
      gradePercent: result.gradePercent,
      vKmh: result.vKmh,
      timeSeconds: result.timeSeconds,
    });
    distanceKm += result.distanceKm;
    elevationM += result.elevationM;
    timeSeconds += result.timeSeconds;
    for (const key of Object.keys(energy)) energy[key] += result[key] * result.timeSeconds;
  }
  if (distanceKm > 1000) return fail("La distancia total tiene que ser como mucho 1000 km.");
  const hours = timeSeconds / 3600;
  const average = climbFromPower({ ...params, distanceKm, elevationM });
  const out = {
    ok: true,
    segments: rows,
    distanceKm,
    elevationM,
    gradePercent: gradePercentFromClimb(distanceKm, elevationM),
    timeSeconds,
    vKmh: distanceKm / hours,
    vam: elevationM / hours,
    powerW: first.powerW,
    wkg: first.wkg,
    rho: first.rho,
    atmosphere: first.atmosphere,
    averageTimeSeconds: average.ok ? average.timeSeconds : null,
  };
  for (const key of Object.keys(energy)) out[key] = energy[key] / timeSeconds;
  if (![out.vKmh, out.vam, out.Pwheel].every(Number.isFinite)) {
    return fail("No se pudo calcular el puerto por tramos.");
  }
  return out;
}

/** Diferencia de tiempo con signo: «+0:42», «−1:05», «+1:02:03». */
export function formatSignedDuration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const rounded = Math.round(seconds);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 3600);
  const minutes = Math.floor((abs % 3600) / 60);
  const secs = String(abs % 60).padStart(2, "0");
  return hours > 0
    ? `${sign}${hours}:${String(minutes).padStart(2, "0")}:${secs}`
    : `${sign}${minutes}:${secs}`;
}
