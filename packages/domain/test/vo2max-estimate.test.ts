import { expect, test } from 'vitest';

import { estimateVo2max } from '../src/index.js';

/** 10 km in 50 min (200 m/min), 60 min elapsed. */
const run = { sport: 'run', durationS: 3600, movingTimeS: 3000, distanceM: 10_000, avgHeartRate: 160 };
const thresholds = { hrMax: 190, hrRest: 50 };

test('ACSM running VO2 over the heart-rate reserve fraction', () => {
  // VO2 = 3.5 + 0.2 × 200 = 43.5; %HRR = (160 − 50) / 140 = 0.786; VO2max = 3.5 + 40 / 0.786 = 54.4.
  expect(estimateVo2max(run, thresholds)).toEqual({ value: 54.4, method: 'acsm_hrr' });
});

test('a faster run at the same heart rate is a higher estimate', () => {
  // 12 km in 50 min: VO2 = 3.5 + 0.2 × 240 = 51.5 → 3.5 + 48 / 0.786 = 64.6.
  expect(estimateVo2max({ ...run, distanceM: 12_000 }, thresholds)?.value).toBe(64.6);
});

test('without a resting HR, 60 bpm is assumed', () => {
  // %HRR = (160 − 60) / 130 = 0.769 → 3.5 + 40 / 0.769 = 55.5.
  expect(estimateVo2max(run, { hrMax: 190 })?.value).toBe(55.5);
});

test('falls back to the elapsed time without a moving time', () => {
  const { movingTimeS: _, ...elapsed } = run;
  // 10 km in 60 min (166.7 m/min): VO2 = 36.83 → 3.5 + 33.33 / 0.786 = 45.9.
  expect(estimateVo2max(elapsed, thresholds)?.value).toBe(45.9);
});

test('no estimate outside the method’s limits', () => {
  expect(estimateVo2max({ ...run, sport: 'ride' }, thresholds)).toBeNull();
  expect(estimateVo2max(run, { hrRest: 50 })).toBeNull();
  const { avgHeartRate: _hr, ...noHeartRate } = run;
  const { distanceM: _d, ...noDistance } = run;
  expect(estimateVo2max(noHeartRate, thresholds)).toBeNull();
  expect(estimateVo2max(noDistance, thresholds)).toBeNull();
  // Too short, too slow (a walk), too easy (< 50 % HRR), too hard (> 95 % HRR).
  expect(estimateVo2max({ ...run, movingTimeS: 1000, distanceM: 3000 }, thresholds)).toBeNull();
  expect(estimateVo2max({ ...run, distanceM: 5000 }, thresholds)).toBeNull();
  expect(estimateVo2max({ ...run, avgHeartRate: 110 }, thresholds)).toBeNull();
  expect(estimateVo2max({ ...run, avgHeartRate: 186 }, thresholds)).toBeNull();
  // Implausible: 19 km in 50 min at 50 % HRR.
  expect(estimateVo2max({ ...run, distanceM: 19_000, avgHeartRate: 120 }, thresholds)).toBeNull();
});

test('no estimate from non-finite inputs', () => {
  expect(estimateVo2max({ ...run, avgHeartRate: Number.NaN }, thresholds)).toBeNull();
  expect(estimateVo2max({ ...run, distanceM: Number.NaN }, thresholds)).toBeNull();
  expect(estimateVo2max(run, { ...thresholds, hrRest: Number.NaN })).toBeNull();
});
