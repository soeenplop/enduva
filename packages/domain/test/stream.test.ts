import { describe, expect, test } from 'vitest';

import { cumulativeDistance, fillGaps, haversineMetres, heldValues, valueAt } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

describe('haversineMetres', () => {
  test('one degree of latitude is about 111.2 km', () => {
    expect(haversineMetres(47, 8, 48, 8)).toBeCloseTo(111_195, -1);
  });
});

describe('fillGaps', () => {
  test('interpolates over time and holds the ends', () => {
    expect(fillGaps([0, 1, 3, 4, 5], [null, 10, null, 40, null])).toEqual([10, 10, 30, 40, 40]);
  });

  test('returns null for an empty column', () => {
    expect(fillGaps([0, 1], [null, null])).toBeNull();
  });
});

describe('valueAt', () => {
  test('interpolates between samples and clamps outside', () => {
    expect(valueAt([0, 10, 20], [0, 100, 300], 15)).toBe(200);
    expect(valueAt([0, 10, 20], [0, 100, 300], -5)).toBe(0);
    expect(valueAt([0, 10, 20], [0, 100, 300], 25)).toBe(300);
  });
});

describe('cumulativeDistance', () => {
  test('prefers the device distance and fills its gaps', () => {
    expect(cumulativeDistance({ time: [0, 1, 2], distance: [0, null, 6], lat: [0, 1, 2], lng: [0, 0, 0] })).toEqual([
      0, 3, 6,
    ]);
  });

  test('falls back to GPS when the device distance column has no sample', () => {
    const distance = cumulativeDistance({ time: [0, 1], distance: [null, null], lat: [0, 0.001], lng: [0, 0] });
    expect(distance![1]).toBeCloseTo(111.2, 1);
  });

  test('derives distance from GPS within 4 % of the true hike distance (jitter adds a little)', () => {
    const { stream, truth } = fixtures.hike;
    const distance = cumulativeDistance(stream)!;
    expect(Math.abs(distance.at(-1)! - truth.distanceM) / truth.distanceM).toBeLessThan(0.04);
  });

  test('adds no distance for GPS jitter while standing still', () => {
    const { stream } = fixtures.hike;
    const distance = cumulativeDistance(stream)!;
    // Samples every 2 s; the break runs from 2700 s to 3000 s.
    expect(distance[1495]! - distance[1355]!).toBeLessThan(10);
  });

  test('returns null without distance or positions', () => {
    expect(cumulativeDistance({ time: [0, 1], heartRate: [100, 101] })).toBeNull();
  });
});

describe('heldValues', () => {
  test('holds each sample until the next one and skips recording gaps', () => {
    expect(heldValues([0, 1, 2, 60, 61], [100, null, 110, 120, 130])).toEqual([
      { value: 100, startS: 0, endS: 2 },
      { value: 120, startS: 60, endS: 61 },
    ]);
  });
});
