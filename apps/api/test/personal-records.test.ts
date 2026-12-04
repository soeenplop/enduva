import { describe, expect, it } from 'vitest';

import { distanceStreamFromStored } from '../src/activities/records.js';

describe('distanceStreamFromStored', () => {
  it('prefers preview.distance when present and valid', () => {
    const stream = distanceStreamFromStored({ time: [0, 100, 200], values: [0, 500, 1000] }, [
      { startS: 0, endS: 250, distanceM: 1000 },
    ]);
    expect(stream).toEqual({ time: [0, 100, 200], distance: [0, 500, 1000] });
  });

  it('reconstructs cumulative distance from splits when preview.distance is absent', () => {
    const stream = distanceStreamFromStored(null, [
      { startS: 0, endS: 240, distanceM: 1000 },
      { startS: 240, endS: 490, distanceM: 1000 },
      { startS: 490, endS: 615, distanceM: 500 },
    ]);
    expect(stream).toEqual({
      time: [0, 240, 490, 615],
      distance: [0, 1000, 2000, 2500],
    });
  });

  it('returns undefined when neither distance preview nor valid splits exist', () => {
    expect(distanceStreamFromStored(null, null)).toBeUndefined();
    expect(distanceStreamFromStored({ time: [0], values: [0] }, [])).toBeUndefined();
    expect(distanceStreamFromStored({ time: [0, 10], values: [0] }, null)).toBeUndefined();
  });
});
