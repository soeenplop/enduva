import { describe, expect, test } from 'vitest';

import { ELEVATION_SMOOTHING, elevationChange, gainLoss, smoothAltitude } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

describe('elevationChange on fixture streams', () => {
  test('GPS smoothing recovers the hike climb from noisy altitude', () => {
    const { stream, truth } = fixtures.hike;
    const raw = elevationChange(stream, { windowS: 0, hysteresisM: 0 })!;
    expect(raw.gainM).toBeGreaterThan(4 * truth.elevationGainM!);
    const smoothed = elevationChange(stream, ELEVATION_SMOOTHING.gps)!;
    expect(Math.abs(smoothed.gainM - truth.elevationGainM!) / truth.elevationGainM!).toBeLessThan(0.05);
    expect(Math.abs(smoothed.lossM - truth.elevationLossM!) / truth.elevationLossM!).toBeLessThan(0.05);
  });

  test.each([
    ['ride', fixtures.ride],
    ['run', fixtures.run],
  ] as const)('barometric smoothing keeps the %s within 2 m', (_, { stream, truth }) => {
    const change = elevationChange(stream, ELEVATION_SMOOTHING.barometric)!;
    expect(Math.abs(change.gainM - truth.elevationGainM!)).toBeLessThan(2);
    expect(Math.abs(change.lossM - truth.elevationLossM!)).toBeLessThan(2);
  });

  test('returns null without altitude', () => {
    expect(elevationChange(fixtures.swimPool.stream)).toBeNull();
  });
});

describe('gainLoss', () => {
  test('counts climbs in full and turns only past the hysteresis', () => {
    expect(gainLoss([0, 1, 2, 10, 8, 9, 3], 3)).toEqual({ gainM: 10, lossM: 7 });
  });

  test('measures the first climb or descent from the extreme before it', () => {
    expect(gainLoss([10, 6, 14], 5)).toEqual({ gainM: 8, lossM: 0 });
    expect(gainLoss([10, 14, 6], 5)).toEqual({ gainM: 0, lossM: 8 });
  });

  test('ignores wiggles below the hysteresis', () => {
    expect(gainLoss([0, 2, 0, 2, 0], 3)).toEqual({ gainM: 0, lossM: 0 });
  });
});

describe('smoothAltitude', () => {
  test('averages over a centred time window and fills gaps', () => {
    expect(smoothAltitude({ time: [0, 1, 2, 3, 4], altitude: [0, 0, 3, null, 0] }, 2)).toEqual([0, 1, 1.5, 1.5, 0.75]);
  });
});
