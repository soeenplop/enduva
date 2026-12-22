import { expect, test } from 'vitest';

import { hrTss, loadFrom, rpeIntensityFactor, srpeLoad, sTss, type ActivityStream } from '../src/index.js';

/** A 1 Hz stream of `seconds` samples at a constant heart rate. */
function steadyHeartRate(seconds: number, bpm: number, startS = 0): ActivityStream {
  const time = Array.from({ length: seconds + 1 }, (_, i) => startS + i);
  return { time, heartRate: time.map(() => bpm) };
}

const thresholds = { hrRest: 50, lthr: 170 };

test('the common scale: one hour at threshold is 100 (Coggan)', () => {
  expect(loadFrom(3600, 1)).toBe(100);
  // Coggan's example: 30 minutes at IF 0.8 is 32.
  expect(loadFrom(1800, 0.8)).toBeCloseTo(32, 10);
  expect(loadFrom(3600, 1, 3)).toBe(100);
});

test('hrTSS: one hour at LTHR is 100', () => {
  const load = hrTss({ stream: steadyHeartRate(3600, 170) }, thresholds);
  expect(load).toEqual({ load: 100, method: 'hrtss', intensityFactor: 1, isEstimate: false });
});

test('hrTSS: half the heart-rate reserve up to LTHR is IF 0.5, a quarter of the load', () => {
  // (110 − 50) / (170 − 50) = 0.5 → 100 × 1 h × 0.25.
  const load = hrTss({ stream: steadyHeartRate(3600, 110) }, thresholds);
  expect(load?.load).toBeCloseTo(25, 10);
  expect(load?.intensityFactor).toBeCloseTo(0.5, 10);
});

test('hrTSS: weights each sample by IF², so intervals score above their average', () => {
  // 30 min at IF 1 + 30 min at IF 0.5: 50 + 12.5, not 1 h at IF 0.75 (56.25).
  const hard = steadyHeartRate(1800, 170);
  const easy = steadyHeartRate(1800, 110, 1801);
  const stream = { time: [...hard.time, ...easy.time], heartRate: [...hard.heartRate!, ...easy.heartRate!] };
  expect(hrTss({ stream }, thresholds)?.load).toBeCloseTo(62.5, 1);
});

test('hrTSS: recording gaps add no load, HR below rest none, spikes are clamped', () => {
  const first = steadyHeartRate(1800, 170);
  const second = steadyHeartRate(1800, 170, 2400);
  const paused = { time: [...first.time, ...second.time], heartRate: [...first.heartRate!, ...second.heartRate!] };
  expect(hrTss({ stream: paused }, thresholds)?.load).toBeCloseTo(100, 10);
  expect(hrTss({ stream: steadyHeartRate(600, 45) }, thresholds)?.load).toBe(0);
  // 300 bpm is a glitch: IF capped at 1.5 → 225 per hour.
  expect(hrTss({ stream: steadyHeartRate(3600, 300) }, thresholds)?.load).toBeCloseTo(225, 10);
});

test('hrTSS: average heart rate without a stream is an estimate', () => {
  // (140 − 50) / 120 = 0.75 → 56.25.
  const load = hrTss({ avgHeartRate: 140, durationS: 3600 }, thresholds);
  expect(load?.load).toBeCloseTo(56.25, 10);
  expect(load?.isEstimate).toBe(true);
});

test('hrTSS: samples too far apart fall back to the average as an estimate, a pause does not', () => {
  const stream = { time: [0, 60], heartRate: [170, 170] };
  const load = hrTss({ stream, avgHeartRate: 170, durationS: 60 }, { hrRest: 60, lthr: 170 });
  expect(load).toMatchObject({ intensityFactor: 1, isEstimate: true });
  expect(load?.load).toBeCloseTo(100 / 60, 10);
  // 20 dense minutes around a 30-minute pause, with only the elapsed time known: the pause adds nothing.
  const first = steadyHeartRate(600, 170);
  const second = steadyHeartRate(600, 170, 2400);
  const paused = { time: [...first.time, ...second.time], heartRate: [...first.heartRate!, ...second.heartRate!] };
  const load20 = hrTss({ stream: paused, avgHeartRate: 170, durationS: 3000 }, thresholds);
  expect(load20?.load).toBeCloseTo(100 / 3, 10);
  expect(load20?.isEstimate).toBe(false);
  // Without any sample the summary is used.
  const empty = { time: [0, 60], heartRate: [null, null] };
  expect(hrTss({ stream: empty, avgHeartRate: 170, durationS: 60 }, { hrRest: 60, lthr: 170 })?.isEstimate).toBe(true);
});

test('hrTSS: default resting HR and auto-estimated thresholds are labelled', () => {
  const stream = steadyHeartRate(3600, 170);
  expect(hrTss({ stream }, { lthr: 170 })).toMatchObject({ load: 100, isEstimate: true });
  expect(hrTss({ stream }, { ...thresholds, estimated: ['lthr'] })?.isEstimate).toBe(true);
  expect(hrTss({ stream }, { ...thresholds, estimated: ['cssMps'] })?.isEstimate).toBe(false);
});

test('hrTSS: no LTHR or no heart rate gives no load', () => {
  expect(hrTss({ stream: steadyHeartRate(60, 150) }, { hrRest: 50 })).toBeNull();
  expect(hrTss({ stream: { time: [0, 60] } }, thresholds)).toBeNull();
  expect(hrTss({ stream: steadyHeartRate(60, 150) }, { hrRest: 50, lthr: 50 })).toBeNull();
});

test('sTSS (TrainingPeaks): IF³ of normalised swim speed against CSS', () => {
  // CSS 1:40/100 m = 1 m/s. One hour at CSS is 100.
  expect(sTss(3600, 3600, { cssMps: 1 })).toEqual({ load: 100, method: 'stss', intensityFactor: 1, isEstimate: false });
  // 1 h at 1:50/100 m including rests: IF = 100 / 110, IF³ = 0.7513 → 75.1.
  expect(sTss(3600 / 1.1, 3600, { cssMps: 1 })?.load).toBeCloseTo(75.13, 2);
  expect(sTss(1000, 1200, { cssMps: 1, estimated: ['cssMps'] })?.isEstimate).toBe(true);
  expect(sTss(1000, 1200, {})).toBeNull();
  expect(sTss(0, 1200, { cssMps: 1 })).toBeNull();
});

test('sRPE → IF: RPE 8 is threshold, RPE 5 sits in the endurance band', () => {
  expect(rpeIntensityFactor(8)).toBe(1);
  expect(rpeIntensityFactor(5)).toBe(0.8125);
  expect(srpeLoad(3600, 8)).toEqual({ load: 100, method: 'srpe_if', intensityFactor: 1, isEstimate: false });
  // Foster's raw sRPE would be 5 × 60 = 300; on the common scale it is 66.
  expect(srpeLoad(3600, 5)?.load).toBeCloseTo(66.02, 2);
  expect(srpeLoad(2700, 7)?.load).toBeCloseTo(75 * 0.9375 ** 2, 10);
});

test('sRPE: an RPE outside (0, 10] or no duration gives no load', () => {
  expect(srpeLoad(3600, 0)).toBeNull();
  expect(srpeLoad(3600, 10.5)).toBeNull();
  expect(srpeLoad(3600, Number.NaN)).toBeNull();
  expect(srpeLoad(0, 5)).toBeNull();
});

test('hrTSS fills only missing moving time at the mean and preserves measured IF squared', () => {
  const stream = { time: [0, 20, 40, 400, 420], heartRate: [170, 170, 170, 110, 110] };
  const input = { stream, avgHeartRate: 110, durationS: 420 };
  const mixed = hrTss({ ...input, movingTimeS: 180 }, thresholds)!;
  expect(mixed.isEstimate).toBe(true);
  expect(mixed.load).toBeCloseTo((100 * (40 + 140 * 0.25)) / 3600, 9);
  expect(hrTss({ ...input, movingTimeS: 60 }, thresholds)).toEqual(hrTss(input, thresholds));
  expect(hrTss({ avgHeartRate: 170, durationS: 420, movingTimeS: 20 }, thresholds)?.load).toBeCloseTo(
    (100 * 20) / 3600,
    9,
  );
});
