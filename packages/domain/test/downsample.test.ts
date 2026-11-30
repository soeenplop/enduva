import { expect, test } from 'vitest';

import { lttb } from '../src/index.js';
import { fixtures } from './fixtures/index.js';

test('downsamples the run heart rate to the threshold, keeping the ends', () => {
  const { time, heartRate } = fixtures.run.stream;
  const indices = lttb(time, heartRate!, 300);
  expect(indices).toHaveLength(300);
  expect(indices[0]).toBe(0);
  expect(indices.at(-1)).toBe(time.length - 1);
  expect(indices.every((index, k) => k === 0 || index > indices[k - 1]!)).toBe(true);
  expect(indices.every((index) => heartRate![index] !== null)).toBe(true);
});

test('keeps a single-sample spike that striding would drop', () => {
  const xs = Array.from({ length: 1000 }, (_, i) => i);
  const ys = xs.map((i) => (i === 503 ? 200 : 100));
  expect(lttb(xs, ys, 50)).toContain(503);
});

test('the last interior point can be chosen despite floating-point bucket edges', () => {
  // 63 points into 9: (61 / 7) * 7 rounds below 61, which used to leave index 61 out of every bucket.
  const xs = Array.from({ length: 63 }, (_, i) => i);
  const ys = xs.map((i) => (i === 61 ? 200 : 100));
  expect(lttb(xs, ys, 9)).toContain(61);
});

test('returns all valid samples when there are fewer than the threshold', () => {
  expect(lttb([0, 1, 2, 3], [1, null, 3, 4], 10)).toEqual([0, 2, 3]);
});

test('rejects a threshold below three', () => {
  expect(() => lttb([0, 1, 2], [0, 1, 2], 2)).toThrow(RangeError);
});
