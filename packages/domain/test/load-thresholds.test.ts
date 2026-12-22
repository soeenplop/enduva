import { expect, test } from 'vitest';

import {
  bestMean,
  cssFromTestSwims,
  estimateLthr,
  estimateThresholds,
  estimateThresholdSpeed,
  observedHrMax,
  restingHrFromSamples,
  riegelOneHourSpeed,
  tanakaHrMax,
  predictedHrMax,
  hrMaxFormulas,
  type ActivityStream,
} from '../src/index.js';

/** 1 Hz stream with heart rate `bpm(t)` and optional constant speed. */
function stream(seconds: number, bpm: (t: number) => number | null, speedMps?: number): ActivityStream {
  const time = Array.from({ length: seconds + 1 }, (_, i) => i);
  return {
    time,
    heartRate: time.map(bpm),
    ...(speedMps === undefined ? {} : { distance: time.map((t) => t * speedMps) }),
  };
}

test('bestMean: time-weighted best window, broken by recording gaps', () => {
  const time = [0, 10, 20, 30, 100, 110, 120];
  const hr = [100, 200, 100, 100, 180, 180, 180];
  // 10 s at 200 is the best 10 s; 20 s at 180 after the gap beats 150 across 0-20.
  expect(bestMean(time, hr, 10)).toBe(200);
  expect(bestMean(time, hr, 20)).toBe(180);
  // A window may end inside a span: 15 s from t = 0 is 10 × 200 + 5 × 100.
  expect(bestMean([0, 10, 20], [200, 100, 100], 15)).toBeCloseTo(2500 / 15, 10);
  expect(bestMean(time, hr, 40)).toBeNull();
  // A late peak: the best 5 s window ends at the last sample, [3, 8] at 180 rather than [0, 5] at 120.
  expect(bestMean([0, 4, 8], [100, 200, 200], 5)).toBeCloseTo(180, 10);
});

test('HRmax: highest 5 s mean, spikes ignored; Tanaka as fallback', () => {
  const sprint = stream(600, (t) => (t === 100 ? 250 : t >= 500 && t < 510 ? 188 : 150));
  expect(observedHrMax([sprint, stream(60, () => null)])).toBe(188);
  expect(observedHrMax([])).toBeNull();
  // Tanaka et al. (2001): age 40 → 180.
  expect(hrMaxFormulas.map((f) => Math.round(predictedHrMax(33, f)))).toEqual([190, 185, 183, 187, 183, 189, 186, 190]);
  expect(tanakaHrMax(40)).toBe(180);
});

test('resting HR is the mean of daily averages', () => {
  expect(restingHrFromSamples([52, 48, 60])).toBeCloseTo(160 / 3);
  expect(restingHrFromSamples([50, 52, 54, 70])).toBe(56.5);
  expect(restingHrFromSamples([])).toBeNull();
});

test('LTHR: 95 % of the best 20 minutes if hard against the reference HRmax, else 89 % of it', () => {
  const tempo = stream(1800, () => 170);
  expect(estimateLthr([tempo], 190)).toBeCloseTo(161.5, 10);
  const easy = stream(3600, () => 130);
  expect(estimateLthr([easy], 190)).toBeCloseTo(169.1, 10);
  expect(estimateLthr([], 190)).toBeCloseTo(169.1, 10);
  expect(estimateLthr([tempo], undefined)).toBeNull();
});

test('an easy-only history cannot pass its own LTHR gate', () => {
  const easy = [{ sport: 'run', stream: stream(1200, () => 130) }] as const;
  // Observed HRmax 130 alone would let 130 pass the 80 % gate; the age reference (185.4) does not.
  expect(estimateThresholds({ ageYears: 40, sessions: easy }).lthr).toBeCloseTo(0.89 * 185.4, 10);
  expect(estimateThresholds({ sessions: easy }).lthr).toBeUndefined();
  expect(estimateThresholds({ sessions: easy }, { hrMax: 150 }).lthr).toBeCloseTo(0.95 * 130, 10);
});

test('threshold pace: Riegel scales best efforts to one hour', () => {
  // (1200 / 3600)^(0.06 / 1.06) = 0.9397.
  expect(riegelOneHourSpeed(4.25, 1200)).toBeCloseTo(3.994, 3);
  expect(riegelOneHourSpeed(4, 3600)).toBe(4);
  // A steady 30-minute run at 4 m/s: the 30-minute effort scales to the highest one-hour speed.
  expect(estimateThresholdSpeed([stream(1800, () => 160, 4)])).toBeCloseTo(riegelOneHourSpeed(4, 1800), 6);
  expect(estimateThresholdSpeed([stream(600, () => 160, 4)])).toBeNull();
});

test('CSS from a 200 m and a 400 m test swim (Wakayoshi)', () => {
  // 400 m in 6:00, 200 m in 2:50: 200 / 190 s.
  expect(cssFromTestSwims(200, 170, 400, 360)).toBeCloseTo(1.0526, 4);
  expect(cssFromTestSwims(400, 360, 200, 170)).toBeNull();
});

test('estimateThresholds: user values win, auto values are labelled', () => {
  const sessions = [
    { sport: 'run', stream: stream(1800, (t) => (t < 1790 ? 170 : 185), 4) },
    { sport: 'strength', stream: stream(60, () => 120) },
  ] as const;
  const auto = estimateThresholds({ ageYears: 40, restingHrSamples: [50, 52, 54], sessions });
  expect(auto.hrMax).toBe(185.4);
  expect(estimateThresholds({ ageYears: 40, formula: 'observed', sessions }).hrMax).toBe(185);
  expect(auto.hrRest).toBe(52);
  expect(auto.lthr).toBeGreaterThan(161.5);
  expect(auto.thresholdSpeedMps).toBeCloseTo(riegelOneHourSpeed(4, 1800), 6);
  expect(auto.cssMps).toBeUndefined();
  expect(auto.estimated).toEqual(['hrMax', 'hrRest', 'lthr', 'thresholdSpeedMps']);

  const withUser = estimateThresholds({ ageYears: 40 }, { lthr: 165, cssMps: 1.1 });
  expect(withUser).toEqual({ hrMax: 185.4, lthr: 165, cssMps: 1.1, estimated: ['hrMax'] });
  expect(estimateThresholds({})).toEqual({});
});
