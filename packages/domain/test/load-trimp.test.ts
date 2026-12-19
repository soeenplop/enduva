import { describe, expect, test } from 'vitest';

import {
  adaptationDecision,
  appliedLoadThresholds,
  type ActivityStream,
  dailyLoadSeries,
  DEFAULT_HRR_AT_THRESHOLD,
  formBands,
  formState,
  hrrAtThreshold,
  LOAD_MODEL_SCALE,
  methodOrder,
  sessionLoad,
  TRIMP_COEFFICIENTS_UNKNOWN,
  trimpExp,
  trimpPerMinute,
} from '../src/index.js';

/** A 1 Hz stream of `seconds` samples at a constant heart rate. */
function steadyHeartRate(seconds: number, bpm: number, startS = 0): ActivityStream {
  const time = Array.from({ length: seconds + 1 }, (_, i) => startS + i);
  return { time, heartRate: time.map(() => bpm) };
}

// HRr = (HR − 50) / (190 − 50): 162 bpm is 0.8.
const thresholds = { hrMax: 190, hrRest: 50, lthr: 169 };

describe('TRIMP^exp', () => {
  test('constant HR: minutes × HRr × a·e^(b·HRr) for male, female and unknown sex', () => {
    const stream = steadyHeartRate(3600, 162);
    const male = trimpExp({ stream }, thresholds, 'male');
    const female = trimpExp({ stream }, thresholds, 'female');
    const unknown = trimpExp({ stream }, thresholds, null);
    expect(male?.load).toBeCloseTo(60 * 0.8 * 0.64 * Math.exp(1.92 * 0.8), 6);
    expect(female?.load).toBeCloseTo(60 * 0.8 * 0.86 * Math.exp(1.67 * 0.8), 6);
    expect(unknown?.load).toBeCloseTo(60 * 0.8 * 0.75 * Math.exp(1.795 * 0.8), 6);
    expect(TRIMP_COEFFICIENTS_UNKNOWN).toEqual({ a: 0.75, b: 1.795 });
    // The mean curve lies between the two.
    expect(unknown!.load).toBeGreaterThan(male!.load);
    expect(unknown!.load).toBeLessThan(female!.load);
    expect(male).toMatchObject({ method: 'trimp', isEstimate: false });
  });

  test('HRr is clamped to [0, 1]; recording gaps count nothing', () => {
    expect(trimpExp({ stream: steadyHeartRate(600, 40) }, thresholds, 'male')?.load).toBe(0);
    const max = trimpExp({ stream: steadyHeartRate(600, 250) }, thresholds, 'male')!;
    expect(max.load).toBeCloseTo(10 * trimpPerMinute(1, { a: 0.64, b: 1.92 }), 6);
    const first = steadyHeartRate(1800, 162);
    const second = steadyHeartRate(1800, 162, 2400);
    const paused = { time: [...first.time, ...second.time], heartRate: [...first.heartRate!, ...second.heartRate!] };
    const whole = trimpExp({ stream: steadyHeartRate(3600, 162) }, thresholds, 'male')!.load;
    expect(trimpExp({ stream: paused }, thresholds, 'male')!.load).toBeCloseTo(whole, 6);
  });

  test('average HR without a stream is an estimate; no HRmax gives no value', () => {
    const load = trimpExp({ avgHeartRate: 162, durationS: 3600 }, thresholds, 'male');
    expect(load?.load).toBeCloseTo(60 * 0.8 * 0.64 * Math.exp(1.92 * 0.8), 6);
    expect(load?.isEstimate).toBe(true);
    expect(trimpExp({ avgHeartRate: 162, durationS: 3600 }, { hrRest: 50 }, 'male')).toBeNull();
    expect(trimpExp({}, thresholds, 'male')).toBeNull();
  });

  test('a condensed HealthKit stream (samples minutes apart) scores from the average HR, not 0', () => {
    // The owner's half marathon of 2026-04-19 (#707): 2:26:38 at 157 bpm, 298 in HealthFit.
    const time = Array.from({ length: 30 }, (_, i) => i * 300);
    const stream = { time, heartRate: time.map(() => 157) };
    const input = { stream, avgHeartRate: 157, durationS: 8798 };
    const run = trimpExp(input, { hrMax: 192, hrRest: 48 }, 'male')!;
    expect(run.load).toBeGreaterThan(280);
    expect(run.load).toBeLessThan(320);
    expect(run.isEstimate).toBe(true);
  });

  test('an estimated HRmax or the default resting HR make it an estimate', () => {
    const stream = steadyHeartRate(600, 150);
    expect(trimpExp({ stream }, { hrMax: 190 }, 'male')?.isEstimate).toBe(true);
    expect(trimpExp({ stream }, { ...thresholds, estimated: ['hrMax'] }, 'male')?.isEstimate).toBe(true);
  });

  test('intensity factor reads like hrTSS: 1.0 at LTHR', () => {
    const atLthr = trimpExp({ stream: steadyHeartRate(3600, 169) }, thresholds, 'male')!;
    expect(atLthr.intensityFactor).toBeCloseTo(1, 6);
    expect(hrrAtThreshold(thresholds)).toBeCloseTo(119 / 140, 10);
    expect(hrrAtThreshold({})).toBe(DEFAULT_HRR_AT_THRESHOLD);
  });

  test('plausibility: a 10 km run mostly above threshold scores like HealthFit’s 181', () => {
    // The owner's run of 2026-12-15 (#699): 10.02 km in about 52 minutes, a 10-minute warm-up near 150 bpm, then
    // 42 minutes above an LTHR of 169 (176-182 bpm), HRmax 192, resting HR 48.
    const warmUp = steadyHeartRate(600, 150);
    const hard = Array.from({ length: 2520 }, (_, i) => 176 + Math.round(3 * Math.sin(i / 120) + 3));
    const time = [...warmUp.time, ...hard.map((_, i) => 601 + i)];
    const stream = { time, heartRate: [...warmUp.heartRate!, ...hard] };
    const run = trimpExp({ stream }, { hrMax: 192, hrRest: 48, lthr: 169 }, 'male')!;
    expect(run.load).toBeGreaterThan(150);
    expect(run.load).toBeLessThan(210);
    // On the TSS scale the same run is roughly half as large.
    const tss = sessionLoad({ sport: 'run', durationS: 3121, stream }, { hrMax: 192, hrRest: 48, lthr: 169 })!;
    expect(tss.method).toBe('hrtss');
    expect(run.load / tss.load).toBeGreaterThan(1.4);
    expect(run.load / tss.load).toBeLessThan(2.2);
  });
});

describe('sessionLoad under the TRIMP model', () => {
  const all = { ...thresholds, thresholdSpeedMps: 4, cssMps: 1 };
  const options = { model: 'trimp', sex: 'male' } as const;

  test('heart rate first: TRIMP^exp takes hrTSS’s place in every order', () => {
    expect(methodOrder('run', 'trimp')).toEqual(['trimp', 'rtss', 'srpe_if']);
    expect(methodOrder('swim_pool', 'trimp')).toEqual(['stss', 'trimp', 'srpe_if']);
    expect(methodOrder('strength', 'trimp')).toEqual(['srpe_if']);
    expect(methodOrder('run', 'tss')).toEqual(['hrtss', 'rtss', 'srpe_if']);
    const stream = steadyHeartRate(3600, 169);
    expect(sessionLoad({ sport: 'ride', durationS: 3600, stream }, all, options)?.method).toBe('trimp');
  });

  test('sRPE converts through the heart-rate reserve that gives the same IF', () => {
    const lthrHour = trimpExp({ stream: steadyHeartRate(3600, 169) }, thresholds, 'male')!.load;
    // RPE 8 is IF 1.0: one hour is worth one hour at LTHR.
    const strength = sessionLoad({ sport: 'strength', durationS: 3600, rpe: 8 }, all, options)!;
    expect(strength).toMatchObject({ method: 'srpe_if', intensityFactor: 1, isEstimate: false });
    expect(strength.load).toBeCloseTo(lthrHour, 1);
    // Without any thresholds the default reserve at threshold (0.85) is used.
    const unknown = sessionLoad({ sport: 'strength', durationS: 3600, rpe: 8 }, {}, { model: 'trimp' })!;
    expect(unknown.load).toBeCloseTo(60 * 0.85 * 0.75 * Math.exp(1.795 * 0.85), 6);
    expect(unknown.load).toBeGreaterThan(170);
    expect(unknown.load).toBeLessThan(180);
  });

  test('sTSS and rTSS convert with their own duration and IF', () => {
    // 3600 m in an hour at a CSS of 1 m/s is IF 1.0: one hour at threshold.
    const lthrHour = trimpExp({ stream: steadyHeartRate(3600, 169) }, thresholds, 'male')!.load;
    const swim = sessionLoad({ sport: 'swim_pool', durationS: 3600, distanceM: 3600 }, all, options)!;
    expect(swim.method).toBe('stss');
    expect(swim.load).toBeCloseTo(lthrHour, 1);
    const half = sessionLoad({ sport: 'swim_pool', durationS: 1800, distanceM: 1800 }, all, options)!;
    expect(half.load).toBeCloseTo(lthrHour / 2, 1);
    const run = sessionLoad(
      { sport: 'run', durationS: 3600, stream: { time: [0, 3600], distance: [0, 14_400] } },
      all,
      options,
    )!;
    expect(run.method).toBe('rtss');
    expect(run.load).toBeCloseTo(lthrHour, 0);
  });
});

describe('form bands scale with the model', () => {
  test('TSS: fresh above +5, fatigued below −10; TRIMP^exp: ×1.75', () => {
    expect(formBands('tss')).toEqual({ fresh: 5, fatigued: -10 });
    expect(formBands('trimp')).toEqual({ fresh: 8.75, fatigued: -17.5 });
    expect(formState(6, formBands('tss'))).toBe('fresh');
    expect(formState(6, formBands('trimp'))).toBe('balanced');
    expect(formState(-15, formBands('tss'))).toBe('fatigued');
    expect(formState(-15, formBands('trimp'))).toBe('balanced');
    expect(formState(-18, formBands('trimp'))).toBe('fatigued');
  });

  test('plan adaptation: the fatigue floor scales, the share of CTL does not', () => {
    const base = { plannedS: 3600, completedS: 3600, rpe: [] };
    const load = { ctl: 30, atl: 55, tsb: -25, estimatedShare: 0, unscoredShare: 0 };
    expect(adaptationDecision({ ...base, load }).reasons).toEqual(['high_fatigue']);
    expect(adaptationDecision({ ...base, load: { ...load, model: 'trimp' } }).reasons).toEqual([]);
    expect(LOAD_MODEL_SCALE.trimp * 20).toBe(35);
    const fatigued = { ...load, ctl: 100, atl: 145, tsb: -45, model: 'trimp' } as const;
    expect(adaptationDecision({ ...base, load: fatigued }).reasons).toEqual(['high_fatigue']);
  });

  test('HealthFit’s numbers are consistent with 1/τ and previous-day TSB', () => {
    // CTL 54 and ATL 87 the day before; a 181 session; TSB the morning after is yesterday's CTL − ATL.
    const [day] = dailyLoadSeries(
      [{ date: '2026-12-15', load: 181, method: 'trimp', sport: 'run', isEstimate: false }],
      {
        from: '2026-12-15',
        to: '2026-12-15',
        seed: { ctl: 54, atl: 87 },
      },
    );
    expect(day!.tsb).toBe(54 - 87);
    expect(day!.ctl).toBeCloseTo(54 + (181 - 54) / 42, 10);
    expect(day!.atl).toBeCloseTo(87 + (181 - 87) / 7, 10);
  });

  test('appliedLoadThresholds reports exact thresholds and default resting HR estimates per method', () => {
    expect(appliedLoadThresholds('trimp', { hrMax: 190, hrRest: 50, estimated: ['hrMax'] })).toEqual([
      { key: 'hrMax', value: 190, isEstimate: true },
      { key: 'hrRest', value: 50, isEstimate: false },
    ]);
    expect(appliedLoadThresholds('trimp', { hrMax: 190 })).toEqual([
      { key: 'hrMax', value: 190, isEstimate: false },
      { key: 'hrRest', value: 60, isEstimate: true },
    ]);
    expect(appliedLoadThresholds('hrtss', { lthr: 170 })).toEqual([
      { key: 'lthr', value: 170, isEstimate: false },
      { key: 'hrRest', value: 60, isEstimate: true },
    ]);
    expect(appliedLoadThresholds('rtss', { thresholdSpeedMps: 4.1, estimated: ['thresholdSpeedMps'] })).toEqual([
      { key: 'thresholdSpeedMps', value: 4.1, isEstimate: true },
    ]);
    expect(appliedLoadThresholds('stss', { cssMps: 1.25 })).toEqual([
      { key: 'cssMps', value: 1.25, isEstimate: false },
    ]);
    expect(appliedLoadThresholds('srpe_if', { hrMax: 190, lthr: 170 })).toEqual([]);
  });
});

test('TRIMP retains measured intensities and estimates only uncovered active time', () => {
  const time = [0, 10, 20, 30, 1030, 1040, 1050];
  const stream = { time, heartRate: [190, 190, 190, 190, 120, 120, 120] };
  const session = { sport: 'run', stream, avgHeartRate: 162, durationS: 1050 } as const;
  const options = { model: 'trimp', sex: 'male' } as const;
  const measured = sessionLoad(session, thresholds, options)!;
  const mixed = sessionLoad({ ...session, movingTimeS: 950 }, thresholds, options)!;
  const missing = trimpExp({ avgHeartRate: 162, durationS: 900 }, thresholds, 'male')!;
  expect(mixed.load).toBeCloseTo(measured.load + missing.load, 9);
  expect(mixed).toMatchObject({ method: 'trimp', isEstimate: true });
  expect(measured.isEstimate).toBe(false);
  expect(sessionLoad({ ...session, movingTimeS: 50 }, thresholds, options)).toEqual(measured);
  expect(sessionLoad({ ...session, movingTimeS: 80 }, thresholds, options)).toEqual(measured);
});

test('a long dropout among hundreds of short samples no longer loses a quarter of the run', () => {
  const time = Array.from({ length: 761 }, (_, i) => i * 5).filter((t) => t <= 300 || t >= 1300);
  const stream = { time, heartRate: time.map(() => 162) };
  const input = { stream, durationS: 3800, movingTimeS: 3750 };
  const full = trimpExp({ avgHeartRate: 162, durationS: 3750 }, thresholds);
  const partial = trimpExp({ ...input, avgHeartRate: 162 }, thresholds);
  expect(partial?.load).toBeCloseTo(full!.load, 8);
  expect(partial?.isEstimate).toBe(true);
  expect(trimpExp(input, thresholds)?.load).toBeCloseTo((full!.load * 2800) / 3750, 8);
});
