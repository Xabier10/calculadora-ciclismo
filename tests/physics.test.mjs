import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CRR_PRESETS,
  cdaFromPowerAndSpeed,
  climbFromPower,
  climbFromTime,
  climbSegmentsFromPower,
  formatDuration,
  formatSignedDuration,
  gradePercentFromClimb,
  parseDecimal,
  parseDuration,
  powerFromSpeed,
  speedFromPower,
  standardAtmosphere,
} from "../physics.js";

const EXCEL_RHO = 1.2233423955784848;

function assertFiniteResult(result) {
  assert.equal(result.ok, true, result.error);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("NaN"), false);
  assert.equal(serialized.includes("Infinity"), false);
}

describe("atmósfera estándar", () => {
  it("a nivel del mar usa T0, p0 y la densidad con R = 8,31447", () => {
    const air = standardAtmosphere(0);
    assert.ok(air);
    assert.ok(Math.abs(air.T - 288.15) < 1e-12);
    assert.ok(Math.abs(air.p - 101325) < 1e-9);
    assert.ok(Math.abs(air.rho - 1.2249770558773228) < 1e-9);
  });

  it("a 1 m no usa LN: T y p bajan un poco respecto al nivel del mar", () => {
    const air = standardAtmosphere(1);
    assert.ok(air);
    assert.ok(Math.abs(air.T - (288.15 - 0.0065)) < 1e-12);
    assert.ok(air.p < 101325);
    assert.ok(air.T < 288.15);
    assert.ok(Math.abs(air.rho - 1.224859412032355) < 1e-9);
  });

  it("rechaza alturas fuera de la troposfera del modelo", () => {
    assert.equal(standardAtmosphere(50000), null);
    assert.ok(standardAtmosphere(11000));
  });
});

describe("v → P, como el bloque del Excel", () => {
  const base = {
    vKmh: 42,
    riderMassKg: 75,
    bikeMassKg: 9,
    gradePercent: 0,
    crr: 0.00363,
    cda: 0.23,
    windHeadKmh: 0,
    etaPercent: 3,
    rho: EXCEL_RHO,
  };

  it("reproduce fuerzas y potencias cacheadas de la hoja", () => {
    const result = powerFromSpeed(base);
    assertFiniteResult(result);
    assert.ok(Math.abs(result.Froll - 2.9912652) < 1e-9);
    assert.ok(Math.abs(result.Fgrav) < 1e-12);
    assert.ok(Math.abs(result.Faero - 19.148706664124337) < 1e-9);
    assert.ok(Math.abs(result.Proll - 34.898094) < 1e-6);
    assert.ok(Math.abs(result.Pgrav) < 1e-9);
    assert.ok(Math.abs(result.Paero - 223.40157774811726) < 1e-6);
    assert.ok(Math.abs(result.Prider - 266.28832138981159) < 1e-6);
  });

  it("con CdA 0,25 reproduce la celda G9", () => {
    const result = powerFromSpeed({ ...base, cda: 0.25 });
    assertFiniteResult(result);
    assert.ok(Math.abs(result.Prider - 286.31535659806957) < 1e-6);
  });

  it("el viento en contra sube la potencia y el viento a favor la baja", () => {
    const still = powerFromSpeed({ ...base, vKmh: 30, cda: 0.25 });
    const head = powerFromSpeed({ ...base, vKmh: 30, cda: 0.25, windHeadKmh: 20 });
    const tail = powerFromSpeed({ ...base, vKmh: 30, cda: 0.25, windHeadKmh: -20 });
    assert.ok(head.Paero > still.Paero);
    assert.ok(still.Paero > tail.Paero);
  });

  it("un viento a favor más rápido que la bici da fuerza aerodinámica negativa", () => {
    const result = powerFromSpeed({ ...base, vKmh: 20, windHeadKmh: -40, cda: 0.3 });
    assertFiniteResult(result);
    assert.ok(result.Faero < 0);
  });

  it("la rodadura lleva el coseno de la pendiente", () => {
    const grade = 10;
    const result = powerFromSpeed({ ...base, gradePercent: grade, vKmh: 18 });
    const theta = Math.atan(grade / 100);
    const expected = 0.00363 * 84 * 9.81 * Math.cos(theta);
    assert.ok(Math.abs(result.Froll - expected) < 1e-9);
    assert.ok(result.Fgrav > 0);
  });

  it("más pérdidas de transmisión piden más potencia del ciclista a la misma velocidad", () => {
    const clean = powerFromSpeed({ ...base, etaPercent: 0 });
    const lossy = powerFromSpeed({ ...base, etaPercent: 3 });
    assert.ok(Math.abs(lossy.Prider - clean.Prider / 0.97) < 1e-6);
    assert.ok(lossy.Prider > clean.Prider);
  });
});

describe("P → v", () => {
  it("reproduce la raíz del cúbico de la hoja (Q9) con la densidad del Excel", () => {
    const result = speedFromPower({
      powerW: 250,
      riderMassKg: 75,
      bikeMassKg: 9,
      gradePercent: 0,
      crr: 0.00252,
      cda: 0.22,
      windHeadKmh: 0,
      etaPercent: 3,
      rho: EXCEL_RHO,
    });
    assertFiniteResult(result);
    assert.ok(Math.abs(result.vKmh - 42.287535381754871) < 1e-4);
  });

  it("cierra el ciclo potencia → velocidad → potencia", () => {
    const input = {
      powerW: 250,
      riderMassKg: 75,
      bikeMassKg: 9,
      gradePercent: 6,
      crr: 0.00363,
      cda: 0.25,
      windHeadKmh: 8,
      etaPercent: 3,
      altitudeM: 500,
    };
    const speed = speedFromPower(input);
    assertFiniteResult(speed);
    const back = powerFromSpeed({ ...input, vKmh: speed.vKmh });
    assertFiniteResult(back);
    assert.ok(Math.abs(back.Prider - input.powerW) < 1e-3);
  });

  it("viento en contra frena, viento a favor acelera y la pendiente fuerte baja la velocidad", () => {
    const common = {
      powerW: 250,
      riderMassKg: 75,
      bikeMassKg: 9,
      crr: 0.00363,
      cda: 0.25,
      etaPercent: 3,
      altitudeM: 0,
      gradePercent: 0,
    };
    const still = speedFromPower({ ...common, windHeadKmh: 0 });
    const head = speedFromPower({ ...common, windHeadKmh: 15 });
    const tail = speedFromPower({ ...common, windHeadKmh: -15 });
    const steep = speedFromPower({ ...common, windHeadKmh: 0, gradePercent: 12 });
    const descent = speedFromPower({ ...common, powerW: 200, windHeadKmh: 0, gradePercent: -8 });
    for (const result of [still, head, tail, steep, descent]) assertFiniteResult(result);
    assert.ok(head.vKmh < still.vKmh);
    assert.ok(still.vKmh < tail.vKmh);
    assert.ok(steep.vKmh < still.vKmh);
    assert.ok(descent.vKmh > still.vKmh);
    assert.ok(Math.abs(still.vKmh - 39.95289312781884) < 1e-4);
  });

  it("no devuelve NaN con pendiente fuerte, viento a favor o potencia justa", () => {
    const samples = [
      { powerW: 0, gradePercent: 10, windHeadKmh: 0, cda: 0.3, crr: 0.004 },
      { powerW: 0, gradePercent: -10, windHeadKmh: 0, cda: 0.3, crr: 0.004 },
      { powerW: 100, gradePercent: 20, windHeadKmh: -30, cda: 0.35, crr: 0.003 },
      { powerW: 80, gradePercent: -12, windHeadKmh: 25, cda: 0.22, crr: 0.005 },
      { powerW: 10, gradePercent: 0, windHeadKmh: 0, cda: 0, crr: 0 },
      { powerW: 200, gradePercent: -15, windHeadKmh: -40, cda: 0.25, crr: 0.004 },
    ];
    for (const sample of samples) {
      const result = speedFromPower({
        riderMassKg: 64,
        bikeMassKg: 10,
        etaPercent: 3,
        altitudeM: 1200,
        ...sample,
      });
      if (result.ok) assertFiniteResult(result);
      else {
        assert.equal(typeof result.error, "string");
        assert.equal(result.error.includes("NaN"), false);
      }
    }
  });
});

describe("CdA", () => {
  it("reproduce la celda V9 del Excel", () => {
    const result = cdaFromPowerAndSpeed({
      powerW: 150,
      vKmh: 32,
      riderMassKg: 75,
      bikeMassKg: 9,
      gradePercent: 0,
      crr: 0.00363,
      windHeadKmh: 0,
      etaPercent: 3,
      rho: EXCEL_RHO,
    });
    assertFiniteResult(result);
    assert.ok(Math.abs(result.cda - 0.27679706452082614) < 1e-9);
  });

  it("recupera el CdA de ida y vuelta, también con viento", () => {
    const input = {
      vKmh: 36,
      riderMassKg: 70,
      bikeMassKg: 8,
      gradePercent: 2,
      crr: 0.004,
      cda: 0.28,
      windHeadKmh: 12,
      etaPercent: 2,
      altitudeM: 800,
    };
    const power = powerFromSpeed(input);
    assertFiniteResult(power);
    const back = cdaFromPowerAndSpeed({ ...input, powerW: power.Prider });
    assertFiniteResult(back);
    assert.ok(Math.abs(back.cda - input.cda) < 1e-6);
  });
});

describe("puerto: fila de Sheet2", () => {
  const excel = {
    distanceKm: 13.91,
    elevationM: 1099,
    riderMassKg: 64,
    bikeMassKg: 10,
    powerW: 280,
    cda: 0.35,
    crr: 0.003,
    etaPercent: 3,
    windHeadKmh: 0,
    altitudeM: 1,
  };

  it("la pendiente coincide con la hoja", () => {
    const grade = gradePercentFromClimb(excel.distanceKm, excel.elevationM);
    assert.ok(Math.abs(grade - 7.9007907979870593) < 1e-12);
  });

  it("velocidad, tiempo y VAM quedan dentro del redondeo del Excel", () => {
    const result = climbFromPower(excel);
    assertFiniteResult(result);
    assert.equal(result.wkg, 280 / 64);
    // Valores cacheados de la hoja (atmósfera con LN y densidad / 8,32558).
    assert.ok(Math.abs(result.vKmh - 15.447328613535433) < 0.002);
    assert.ok(Math.abs(result.timeSeconds - 3241.7255599859413) < 0.2);
    assert.ok(Math.abs(result.vam - 1220.4611176330295) < 0.1);
    // Referencia de este modelo (atmósfera estándar, h = 1 m, con coseno).
    assert.ok(Math.abs(result.vKmh - 15.447736040492707) < 1e-4);
    assert.ok(Math.abs(result.timeSeconds - 3241.640060960209) < 1e-3);
    assert.ok(Math.abs(result.vam - 1220.4933075845784) < 1e-3);
    assert.equal(formatDuration(result.timeSeconds), "0:54:02");
  });

  it("el tiempo objetivo devuelve los 280 W", () => {
    const forward = climbFromPower(excel);
    const back = climbFromTime({ ...excel, timeSeconds: forward.timeSeconds });
    assertFiniteResult(back);
    assert.ok(Math.abs(back.powerW - 280) < 1e-3);
    assert.ok(Math.abs(back.wkg - 4.375) < 1e-6);
    assert.ok(Math.abs(back.vam - forward.vam) < 1e-6);
  });
});

describe("entradas", () => {
  it("acepta coma decimal y rechaza texto", () => {
    assert.equal(parseDecimal("13,91"), 13.91);
    assert.equal(parseDecimal(" 0.00363 "), 0.00363);
    assert.equal(parseDecimal(""), null);
    assert.equal(parseDecimal("abc"), null);
    assert.equal(parseDecimal("1,2,3"), null);
  });

  it("lee mm:ss y h:mm:ss", () => {
    assert.equal(parseDuration("54:02"), 54 * 60 + 2);
    assert.equal(parseDuration("0:54:02"), 54 * 60 + 2);
    assert.equal(parseDuration("1:05:00"), 3900);
    assert.equal(parseDuration("90:00"), 5400);
    assert.equal(parseDuration("1:60:00"), null);
    assert.equal(parseDuration("54"), null);
    assert.equal(formatDuration(3241.64), "0:54:02");
  });

  it("los presets de Crr son los de la hoja", () => {
    const byId = Object.fromEntries(CRR_PRESETS.map((preset) => [preset.id, preset.crr]));
    assert.equal(byId["ordu-dk"], 0.00561);
    assert.equal(byId["ordu-eus"], 0.0057);
    assert.equal(byId.gp5000, 0.00363);
    assert.equal(byId["gp5000-tt"], 0.00252);
  });

  it("mensajes claros en vez de NaN", () => {
    const bad = [
      speedFromPower({
        powerW: 200,
        riderMassKg: 70,
        bikeMassKg: 8,
        gradePercent: 0,
        crr: 0.004,
        cda: 0.3,
        windHeadKmh: 0,
        etaPercent: 100,
        altitudeM: 0,
      }),
      climbFromPower({
        distanceKm: 0,
        elevationM: 100,
        powerW: 200,
        riderMassKg: 70,
        bikeMassKg: 8,
        crr: 0.004,
        cda: 0.3,
        windHeadKmh: 0,
        etaPercent: 3,
        altitudeM: 0,
      }),
      cdaFromPowerAndSpeed({
        powerW: 100,
        vKmh: 30,
        riderMassKg: 70,
        bikeMassKg: 8,
        gradePercent: 0,
        crr: 0.004,
        windHeadKmh: -30,
        etaPercent: 3,
        altitudeM: 0,
      }),
      powerFromSpeed({
        vKmh: 30,
        riderMassKg: 70,
        bikeMassKg: 8,
        gradePercent: 0,
        crr: 3.63,
        cda: 0.3,
        windHeadKmh: 0,
        etaPercent: 3,
        altitudeM: 20000,
      }),
    ];
    for (const result of bad) {
      assert.equal(result.ok, false);
      assert.equal(typeof result.error, "string");
      assert.ok(result.error.length > 0);
      assert.equal(JSON.stringify(result).includes("NaN"), false);
    }
  });
});

describe("puerto por tramos", () => {
  const base = {
    riderMassKg: 75,
    bikeMassKg: 9,
    altitudeM: 0,
    windHeadKmh: 0,
    etaPercent: 3,
    crr: 0.00363,
    cda: 0.25,
    powerW: 250,
  };

  it("un solo tramo da lo mismo que el puerto normal", () => {
    const one = climbSegmentsFromPower({ ...base, segments: [{ distanceKm: 10, elevationM: 800 }] });
    const plain = climbFromPower({ ...base, distanceKm: 10, elevationM: 800 });
    assert.equal(one.ok, true);
    assert.ok(Math.abs(one.timeSeconds - plain.timeSeconds) < 1e-9);
    assert.ok(Math.abs(one.Pwheel - plain.Pwheel) < 1e-9);
    assert.ok(Math.abs(one.averageTimeSeconds - plain.timeSeconds) < 1e-9);
  });

  it("suma tiempos, y un puerto irregular tarda más que su media", () => {
    const segments = [
      { distanceKm: 3, elevationM: 150 },
      { distanceKm: 4, elevationM: 440 },
      { distanceKm: 3, elevationM: 210 },
    ];
    const result = climbSegmentsFromPower({ ...base, segments });
    assert.equal(result.ok, true);
    const sum = result.segments.reduce((total, s) => total + s.timeSeconds, 0);
    assert.ok(Math.abs(result.timeSeconds - sum) < 1e-9);
    assert.equal(result.distanceKm, 10);
    assert.equal(result.elevationM, 800);
    assert.ok(result.timeSeconds > result.averageTimeSeconds);
    // La potencia media en rueda es la de la potencia constante.
    assert.ok(Math.abs(result.Pwheel - 250 * 0.97) < 1e-6);
  });

  it("dice qué tramo falla", () => {
    const result = climbSegmentsFromPower({ ...base, segments: [{ distanceKm: 1, elevationM: 50 }, { distanceKm: 0, elevationM: 10 }] });
    assert.equal(result.ok, false);
    assert.match(result.error, /^Tramo 2:/);
    assert.equal(climbSegmentsFromPower({ ...base, segments: [] }).ok, false);
  });

  it("formatea diferencias de tiempo con signo", () => {
    assert.equal(formatSignedDuration(42), "+0:42");
    assert.equal(formatSignedDuration(-65), "−1:05");
    assert.equal(formatSignedDuration(3723), "+1:02:03");
    assert.equal(formatSignedDuration(0.3), "±0:00");
  });
});
