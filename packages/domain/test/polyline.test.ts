import { expect, test } from 'vitest';

import { decodePolyline, encodePolyline, routePoints } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

// Example from Google's "Encoded Polyline Algorithm Format" documentation.
const GOOGLE_POINTS = [
  [38.5, -120.2],
  [40.7, -120.95],
  [43.252, -126.453],
] as const;
const GOOGLE_ENCODED = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';

test('matches the reference encoding', () => {
  expect(encodePolyline(GOOGLE_POINTS)).toBe(GOOGLE_ENCODED);
  expect(decodePolyline(GOOGLE_ENCODED)).toEqual(GOOGLE_POINTS);
});

test('round-trips the run route within the precision', () => {
  const route = routePoints(fixtures.run.stream);
  // The 10 s GPS dropout leaves no position.
  expect(route).toHaveLength(fixtures.run.stream.time.length - 10);
  for (const precision of [5, 6]) {
    const decoded = decodePolyline(encodePolyline(route, precision), precision);
    expect(decoded).toHaveLength(route.length);
    decoded.forEach(([lat, lng], i) => {
      expect(Math.abs(lat - route[i]![0])).toBeLessThanOrEqual(0.5 / 10 ** precision + 1e-12);
      expect(Math.abs(lng - route[i]![1])).toBeLessThanOrEqual(0.5 / 10 ** precision + 1e-12);
    });
  }
});

test('handles empty input and rejects a truncated string', () => {
  expect(encodePolyline([])).toBe('');
  expect(routePoints(fixtures.swimPool.stream)).toEqual([]);
  expect(() => decodePolyline('_p~iF~ps|U_')).toThrow(RangeError);
});
