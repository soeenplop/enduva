import { expect, test } from 'vitest';

import { gradeFactor, METHOD_ORDER, normalisedSpeed, rTss, sessionLoad, type ActivityStream } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

/** A 1 Hz stream at constant speed for `seconds`, climbing `grade` metres per metre. */
function steady(seconds: number, speedMps: number, grade = 0): ActivityStream {
  const time = Array.from({ length: seconds + 1 }, (_, i) => i);
  return {
    time,
    distance: time.map((t) => t * speedMps),
    altitude: time.map((t) => 100 + t * speedMps * grade),
  };
}

const threshold = { thresholdSpeedMps: 4 };

test('Minetti grade factor: flat is 1, 10 % uphill costs 66 % more, moderate downhill less', () => {
  expect(gradeFactor(0)).toBe(1);
  // C(0.1) = 0.0016 − 0.0030 − 0.0433 + 0.463 + 1.95 + 3.6 = 5.968 J/(kg·m) → 5.968 / 3.6.
  expect(gradeFactor(0.1)).toBeCloseTo(1.6578, 3);
  expect(gradeFactor(-0.1)).toBeLessThan(1);
  expect(gradeFactor(2)).toBe(gradeFactor(0.45));
});

test('rTSS: one hour at threshold pace on the flat is 100', () => {
  const load = rTss({ sport: 'run', stream: steady(3600, 4) }, threshold);
  expect(load?.load).toBeCloseTo(100, 6);
  expect(load).toMatchObject({ method: 'rtss', isEstimate: false });
});

test('rTSS: 4:10/km against 4:00/km threshold for 30 min is IF 0.96, 46.1', () => {
  const load = rTss({ sport: 'run', stream: steady(1800, 1000 / 250) }, { thresholdSpeedMps: 1000 / 240 });
  expect(load?.intensityFactor).toBeCloseTo(0.96, 6);
  expect(load?.load).toBeCloseTo(46.08, 2);
});

test('rTSS: a steady climb counts as the flat speed with the same cost', () => {
  const load = rTss({ sport: 'run', stream: steady(3600, 2.4, 0.1) }, threshold);
  // 2.4 m/s × 1.658 ≈ 3.98 m/s graded; the smoothed altitude bends at both ends, so allow 1 %.
  expect(load?.intensityFactor).toBeCloseTo((2.4 * gradeFactor(0.1)) / 4, 2);
});

test('rTSS: sub-second and irregular samples are time-weighted into each second', () => {
  // Half a second at 2 m/s, half a second at 4 m/s, for an hour: 3 m/s on average.
  const time = Array.from({ length: 7201 }, (_, i) => i / 2);
  const distance = time.map((t) => 3 * Math.floor(t) + (t % 1 === 0 ? 0 : 1));
  const alternating = rTss({ sport: 'run', stream: { time, distance } }, { thresholdSpeedMps: 3 });
  expect(alternating?.load).toBeCloseTo(100, 6);
  // Irregular spacing (0.7, 1.6, 0.4, 1.3 s, repeating) at a constant 3 m/s.
  const steps = [0.7, 1.6, 0.4, 1.3];
  const irregular = [0];
  while (irregular[irregular.length - 1]! < 3600)
    irregular.push(irregular[irregular.length - 1]! + steps[irregular.length % 4]!);
  const constant = rTss(
    { sport: 'run', stream: { time: irregular, distance: irregular.map((t) => 3 * t) } },
    { thresholdSpeedMps: 3 },
  );
  expect(constant?.intensityFactor).toBeCloseTo(1, 6);
});

test('normalised speed weights surges like normalised power', () => {
  const surges = Array.from({ length: 600 }, (_, i) => (Math.floor(i / 60) % 2 === 0 ? 5 : 3));
  expect(normalisedSpeed(surges)).toBeGreaterThan(4);
  expect(normalisedSpeed([3, 5])).toBe(4);
  expect(normalisedSpeed([])).toBe(0);
});

test('rTSS: the fixture run counts moving time only', () => {
  const { stream, truth } = fixtures.run;
  const load = rTss({ sport: 'run', stream }, { thresholdSpeedMps: 3.5 });
  const average = truth.distanceM / truth.movingS / 3.5;
  expect(load).not.toBeNull();
  // Moving time within 2 % of the truth, normalised speed close to the average of a steady run.
  expect(load!.load / load!.intensityFactor ** 2).toBeCloseTo((100 * truth.movingS) / 3600, -1);
  expect(load!.intensityFactor).toBeGreaterThan(average * 0.97);
  expect(load!.intensityFactor).toBeLessThan(average * 1.15);
});

test('rTSS: average speed without a stream is an estimate; no threshold or distance gives no load', () => {
  expect(rTss({ sport: 'run', distanceM: 14_400, movingTimeS: 3600 }, threshold)).toMatchObject({
    load: 100,
    isEstimate: true,
  });
  expect(rTss({ sport: 'run', stream: steady(600, 3) }, {})).toBeNull();
  expect(rTss({ sport: 'run', stream: { time: [0, 600] } }, threshold)).toBeNull();
});

const all = { hrRest: 50, lthr: 170, thresholdSpeedMps: 4, cssMps: 1 };
const heartRate = (stream: ActivityStream) => ({ ...stream, heartRate: stream.time.map(() => 170) });

test('sessionLoad: picks the method by sport and records it', () => {
  const stream = heartRate(steady(3600, 4));
  // Runs with heart rate use hrTSS (#699); rTSS only without it.
  expect(sessionLoad({ sport: 'run', durationS: 3600, stream }, all)?.method).toBe('hrtss');
  expect(sessionLoad({ sport: 'run', durationS: 3600, stream: steady(3600, 4) }, all)?.method).toBe('rtss');
  expect(sessionLoad({ sport: 'hike', durationS: 3600, stream }, all)?.method).toBe('hrtss');
  expect(sessionLoad({ sport: 'ride', durationS: 3600, stream }, all)?.method).toBe('hrtss');
  expect(sessionLoad({ sport: 'swim_pool', durationS: 3600, distanceM: 3600 }, all)?.method).toBe('stss');
  expect(sessionLoad({ sport: 'strength', durationS: 3600, rpe: 8, stream }, all)?.method).toBe('srpe_if');
});

test('sessionLoad: falls through missing thresholds and prefers a measured value over an estimate', () => {
  const stream = heartRate(steady(3600, 4));
  expect(sessionLoad({ sport: 'run', durationS: 3600, stream }, { hrRest: 50, lthr: 170 })?.method).toBe('hrtss');
  // rTSS from a summary is an estimate; hrTSS from the stream is not.
  const summary = { sport: 'run', durationS: 3600, distanceM: 14_400, movingTimeS: 3600 } as const;
  expect(sessionLoad({ ...summary, stream: { time: stream.time, heartRate: stream.heartRate } }, all)?.method).toBe(
    'hrtss',
  );
  expect(sessionLoad(summary, all)).toMatchObject({ method: 'rtss', isEstimate: true });
  expect(sessionLoad({ sport: 'ride', durationS: 3600, rpe: 5 }, {})?.method).toBe('srpe_if');
  expect(sessionLoad({ sport: 'strength', durationS: 3600 }, all)).toBeNull();
});

test('sessionLoad: other sports (padel, HIIT …) use hrTSS, then sRPE, never a pace method', () => {
  expect(METHOD_ORDER.other).toEqual(['hrtss', 'srpe_if']);
  const stream = heartRate(steady(3600, 4));
  expect(sessionLoad({ sport: 'other', durationS: 3600, stream, rpe: 5 }, all)).toMatchObject({
    method: 'hrtss',
    isEstimate: false,
  });
  expect(sessionLoad({ sport: 'other', durationS: 3600, stream, rpe: 8 }, all)?.load).toBeCloseTo(100, 6);
  // No LTHR: the RPE gives the load. A distance never brings rTSS in.
  const noHr = { sport: 'other', durationS: 3600, distanceM: 14_400, movingTimeS: 3600 } as const;
  expect(sessionLoad({ ...noHr, rpe: 8 }, { thresholdSpeedMps: 4 })).toMatchObject({ method: 'srpe_if', load: 100 });
  expect(sessionLoad(noHr, { thresholdSpeedMps: 4 })).toBeNull();
});

test('one hour at threshold is about 100 by every method', () => {
  const stream = heartRate(steady(3600, 4));
  const loads = [
    sessionLoad({ sport: 'run', durationS: 3600, stream: steady(3600, 4) }, all),
    sessionLoad({ sport: 'ride', durationS: 3600, stream }, all),
    sessionLoad({ sport: 'swim_pool', durationS: 3600, distanceM: 3600 }, all),
    sessionLoad({ sport: 'strength', durationS: 3600, rpe: 8 }, all),
  ];
  expect(loads.map((l) => l?.method)).toEqual(['rtss', 'hrtss', 'stss', 'srpe_if']);
  for (const l of loads) expect(l?.load).toBeCloseTo(100, 6);
});
