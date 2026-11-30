import { describe, expect, test } from 'vitest';

import { KILOMETRE_M, MILE_M, MOVING_SPEED_THRESHOLD_MPS, splitsByDistance, summarizeRanges } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe('splitsByDistance', () => {
  const { stream, truth } = fixtures.run;
  const options = { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS.run };

  test('splits the run into full kilometres plus the remainder', () => {
    const splits = splitsByDistance(stream, KILOMETRE_M, options);
    expect(splits).toHaveLength(6);
    for (const split of splits.slice(0, 5)) expect(split.distanceM).toBeCloseTo(1000, 6);
    expect(splits[5]!.distanceM).toBeCloseTo(truth.distanceM - 5000, 6);
    expect(sum(splits.map((s) => s.elapsedS))).toBeCloseTo(truth.elapsedS, 6);
    expect(Math.abs(sum(splits.map((s) => s.movingS)) - truth.movingS)).toBeLessThanOrEqual(10);
    splits.forEach((split, i) => {
      expect(split.index).toBe(i);
      expect(split.avgHeartRateBpm).toBeGreaterThan(110);
      expect(split.maxHeartRateBpm).toBeLessThan(170);
    });
  });

  test('the split with the recorded stop has about 60 s less moving than elapsed time', () => {
    const second = splitsByDistance(stream, KILOMETRE_M, options)[1]!;
    expect(second.startS).toBeLessThan(600);
    expect(second.endS).toBeGreaterThan(660);
    expect(second.elapsedS - second.movingS).toBeGreaterThan(50);
    expect(second.elapsedS - second.movingS).toBeLessThan(65);
  });

  test('splits by mile', () => {
    const splits = splitsByDistance(stream, MILE_M, options);
    expect(splits).toHaveLength(4);
    expect(splits[0]!.distanceM).toBeCloseTo(MILE_M, 6);
  });

  test('interpolates the crossing time between samples', () => {
    const splits = splitsByDistance({ time: [0, 10, 20], distance: [0, 600, 1200] }, KILOMETRE_M, options);
    expect(splits.map((s) => s.endS)).toEqual([expect.closeTo(16.667, 3), 20]);
  });

  test('a pause at the end of an exact-distance activity belongs to the last split', () => {
    const splits = splitsByDistance({ time: [0, 100, 200], distance: [0, 1000, 1000] }, KILOMETRE_M, options);
    expect(splits).toHaveLength(1);
    expect(splits[0]).toMatchObject({ startS: 0, endS: 200, elapsedS: 200, distanceM: 1000 });
  });

  test('returns no splits without distance', () => {
    expect(splitsByDistance({ time: [0, 1], heartRate: [100, 100] }, KILOMETRE_M, options)).toEqual([]);
  });
});

describe('summarizeRanges', () => {
  test('summarises each pool length of the swim', () => {
    const { stream, lengths } = fixtures.swimPool;
    const segments = summarizeRanges(stream, lengths!, { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS.swim_pool });
    expect(segments).toHaveLength(20);
    for (const segment of segments) {
      expect(segment.distanceM).toBeCloseTo(25, 6);
      expect(segment.movingS).toBe(segment.elapsedS);
      // Heart rate arrives only every 7 s, but every length still gets an average.
      expect(segment.avgHeartRateBpm).not.toBeNull();
    }
  });

  test('weights heart rate by time and ignores missing samples', () => {
    const [lap] = summarizeRanges(
      { time: [0, 10, 20, 30], heartRate: [100, null, 160, 170] },
      [{ startS: 0, endS: 30 }],
      { minSpeedMps: 0.5 },
    );
    expect(lap!.avgHeartRateBpm).toBe(120);
    expect(lap!.maxHeartRateBpm).toBe(170);
  });

  test('the maximum includes a held value that contributes to the average', () => {
    const [lap] = summarizeRanges({ time: [0, 10, 20], heartRate: [180, 100, 100] }, [{ startS: 5, endS: 15 }], {
      minSpeedMps: 0.5,
    });
    expect(lap!.avgHeartRateBpm).toBe(140);
    expect(lap!.maxHeartRateBpm).toBe(180);
  });
});
