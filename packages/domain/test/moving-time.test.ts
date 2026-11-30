import { describe, expect, test } from 'vitest';

import { elapsedTime, MOVING_SPEED_THRESHOLD_MPS, movingIntervals, movingTime } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

describe('movingTime on fixture streams', () => {
  // The centred speed window blurs each stop edge by a few seconds, hence the tolerances.
  test.each([
    ['run', fixtures.run, 10],
    ['ride', fixtures.ride, 10],
    ['hike', fixtures.hike, 30],
    ['swim_pool', fixtures.swimPool, 20],
  ] as const)('%s matches the true moving time', (_, { sport, stream, truth }, tolerance) => {
    expect(elapsedTime(stream)).toBe(truth.elapsedS);
    const moving = movingTime(stream, { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS[sport] });
    expect(Math.abs(moving - truth.movingS)).toBeLessThanOrEqual(tolerance);
  });

  test('the auto-pause gap of the run counts as stopped', () => {
    const { stream } = fixtures.run;
    const gap = stream.time.findIndex((t, i) => stream.time[i + 1]! - t > 60);
    expect(movingIntervals(stream, { minSpeedMps: 0.5 })[gap]).toBe(false);
  });
});

describe('movingIntervals fallbacks', () => {
  test('a gap with distance covered (GPS dropout) counts as moving', () => {
    const moving = movingIntervals({ time: [0, 1, 61, 62], distance: [0, 3, 183, 186] }, { minSpeedMps: 0.5 });
    expect(moving).toEqual([true, true, true]);
  });

  test('uses the speed column without distance', () => {
    const moving = movingIntervals({ time: [0, 1, 2, 3], speed: [3, 0, null, 3] }, { minSpeedMps: 0.5 });
    expect(moving).toEqual([true, false, true]);
  });

  test('counts everything as moving without distance or speed', () => {
    expect(movingTime({ time: [0, 30, 60], heartRate: [90, 100, 110] }, { minSpeedMps: 0.5 })).toBe(60);
  });
});
