import { gzipSync } from 'node:zlib';

import { STREAM_FORMAT } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type ActivityStream, bestEffortForDistance } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import { loadHeartRateZones } from '../src/activities/records.js';
import { parseStream, PREVIEW_POINTS, summarizeStream } from '../src/activities/streams.js';
import type { Storage } from '../src/storage/storage.js';

const gz = (value: unknown) => gzipSync(JSON.stringify(value));

/** Builds a 1 Hz stream with piecewise-constant speed segments `[durationS, speedMps]`. */
function piecewiseDistanceStream(segments: readonly (readonly [number, number])[]) {
  const time: number[] = [0];
  const distance: number[] = [0];
  let t = 0;
  let d = 0;
  for (const [durationS, speedMps] of segments) {
    for (let s = 0; s < durationS; s++) {
      t += 1;
      d += speedMps;
      time.push(t);
      distance.push(d);
    }
  }
  return { format: STREAM_FORMAT, time, distance };
}

/** Builds a 1 Hz GPS-only stream (heading due north) with piecewise-constant speed segments `[durationS, speedMps]`. */
function piecewiseGpsStream(segments: readonly (readonly [number, number])[]) {
  const time: number[] = [0];
  const lat: number[] = [52.5];
  const lng: number[] = [13.4];
  let t = 0;
  let d = 0;
  for (const [durationS, speedMps] of segments) {
    for (let s = 0; s < durationS; s++) {
      t += 1;
      d += speedMps;
      time.push(t);
      lat.push(52.5 + d / 111_195);
      lng.push(13.4);
    }
  }
  return { format: STREAM_FORMAT, time, lat, lng };
}

const fakeTx = {
  execute: async () => ({
    rows: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        user_id: '00000000-0000-4000-8000-000000000002',
        revision: '00000000-0000-4000-8000-000000000003',
      },
    ],
  }),
} as unknown as Transaction;

const fakeStorage = (open: Storage['open']): Storage => ({ open }) as unknown as Storage;

describe('loadHeartRateZones', () => {
  const activity = {
    id: '00000000-0000-4000-8000-000000000001',
    localDate: '2026-11-15',
    maxHeartRate: 180,
  };

  it('returns undefined without Storage rather than fabricating from preview data', async () => {
    await expect(loadHeartRateZones(fakeTx, undefined, activity, { channels: ['heartRate'] })).resolves.toBeUndefined();
  });

  it('returns undefined when Storage misses the stream object or fails transiently', async () => {
    const missing = fakeStorage(async () => undefined);
    await expect(loadHeartRateZones(fakeTx, missing, activity, { channels: ['heartRate'] })).resolves.toBeUndefined();

    const failing = fakeStorage(async () => {
      throw new Error('storage down');
    });
    await expect(loadHeartRateZones(fakeTx, failing, activity, { channels: ['heartRate'] })).resolves.toBeUndefined();
  });
});

describe('summarizeStream full-stream bestEfforts', () => {
  it('computes exact full-stream best efforts around a pause in streams longer than PREVIEW_POINTS', () => {
    const raw = piecewiseDistanceStream([
      [400, 2.5],
      [120, 0],
      [200, 5.0],
      [480, 2.5],
    ]);
    expect(raw.time.length).toBeGreaterThan(PREVIEW_POINTS);
    const parsed = parseStream(gz(raw));
    const summary = summarizeStream(parsed, 'run');
    const exact1k = bestEffortForDistance(parsed as ActivityStream, 1_000)!;
    const stored1k = summary.bestEfforts.find((e) => e.distanceM === 1_000);
    expect(stored1k).toBeDefined();
    expect(stored1k!.elapsedS).toBeCloseTo(exact1k.elapsedS, 6);
    expect(stored1k!.elapsedS).toBeCloseTo(200, 6);
  });

  it('computes rolling 1 km best efforts from GPS-only streams across fixed 1 km split boundaries', () => {
    // 500 m slow (2.5 m/s = 200 s), then 1000 m fast (5 m/s = 200 s), then 500 m slow (2.5 m/s = 200 s).
    // Fixed 1 km splits are both 300 s, whereas the true rolling 1 km best effort is ~200 s.
    const raw = piecewiseGpsStream([
      [200, 2.5],
      [200, 5.0],
      [200, 2.5],
    ]);
    const parsed = parseStream(gz(raw));
    const summary = summarizeStream(parsed, 'run');
    expect(summary.channels).toEqual(['lat', 'lng']);
    const fullSplits = summary.splits.filter((s) => s.distanceM >= 999);
    expect(fullSplits).toHaveLength(2);
    for (const split of fullSplits) expect(split.elapsedS).toBeGreaterThan(280);
    const stored1k = summary.bestEfforts.find((e) => e.distanceM === 1_000);
    expect(stored1k).toBeDefined();
    expect(stored1k!.elapsedS).toBeGreaterThan(195);
    expect(stored1k!.elapsedS).toBeLessThan(205);
  });
});
