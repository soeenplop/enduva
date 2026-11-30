// Stream validation and derived data (ADR-0003), without a database.
import type { IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';

import { STREAM_FORMAT, STREAM_MAX_JSON_BYTES } from '@enduva/contracts';
import { decodePolyline } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import {
  MAX_SPLITS,
  parseStream,
  PREVIEW_POINTS,
  readBody,
  serializeStream,
  summarizeStream,
  withinSplitBound,
} from '../src/activities/streams.js';
import { ProblemException } from '../src/problem/problem.js';
import { runStream } from './activity-fixtures.js';

const gz = (value: unknown) => gzipSync(JSON.stringify(value));
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof ProblemException ? error.code : 'other';
  }
  return 'none';
};

describe('parseStream', () => {
  it('accepts a valid stream', () => {
    expect(parseStream(gz(runStream(10))).time).toHaveLength(10);
  });

  it.each([
    ['not gzip', Buffer.from('{"format":"enduva-stream-1"}')],
    ['not JSON', gzipSync('{')],
    ['no format', gz({ time: [0, 1] })],
    ['an unknown column', gz({ ...runStream(3), temperature: [1, 2, 3] })],
    ['a column of another length', gz({ ...runStream(3), heartRate: [1, 2] })],
    ['time that does not increase', gz({ ...runStream(3), time: [0, 2, 2] })],
    ['an implausible value', gz({ ...runStream(3), heartRate: [1, 400, 2] })],
    ['lat without lng', gz({ format: STREAM_FORMAT, time: [0, 1], lat: [1, 2] })],
    ['a decreasing distance', gz({ format: STREAM_FORMAT, time: [0, 1, 2], distance: [0, 5, 4] })],
  ])('refuses %s', (_, body) => {
    expect(code(() => parseStream(body))).toBe('bad_request');
  });

  it('refuses a body that inflates beyond the JSON limit', () => {
    const bomb = gzipSync(Buffer.alloc(STREAM_MAX_JSON_BYTES + 1, 0x20));
    expect(bomb.length).toBeLessThan(100_000);
    expect(code(() => parseStream(bomb))).toBe('payload_too_large');
  });
});

describe('serializeStream', () => {
  it('stores the validated columns in a fixed order', () => {
    const { heartRate, ...rest } = runStream(3);
    const stored = JSON.parse(
      gunzipSync(serializeStream(parseStream(gz({ heartRate, ...rest })))).toString(),
    ) as object;
    expect(Object.keys(stored)).toEqual(['format', 'time', 'lat', 'lng', 'distance', 'heartRate']);
  });
});

describe('summarizeStream', () => {
  it('downsamples every channel, encodes the route and splits by kilometre', () => {
    const summary = summarizeStream(parseStream(gz(runStream(3600))), 'run');
    expect(summary).toMatchObject({ sampleCount: 3600, durationS: 3599 });
    expect(summary.channels).toEqual(['lat', 'lng', 'distance', 'heartRate']);
    for (const series of Object.values(summary.preview)) {
      expect(series.time.length).toBe(PREVIEW_POINTS);
      expect(series.values.length).toBe(PREVIEW_POINTS);
    }
    expect(summary.preview['heartRate']!.values.every((v) => v !== null)).toBe(true);
    const route = decodePolyline(summary.routePolyline!);
    expect(route.length).toBe(2500);
    expect(route.at(-1)![0]).toBeCloseTo(52.5 + (3599 * 3) / 111_195, 5);
    expect(summary.splits.map((split) => Math.round(split.distanceM))).toEqual([
      ...Array.from({ length: 10 }, () => 1000),
      797,
    ]);
  });

  it('has no route without positions and no splits in the pool', () => {
    const { lat: _lat, lng: _lng, ...noGps } = runStream(100);
    const summary = summarizeStream(parseStream(gz(noGps)), 'swim_pool');
    expect(summary.routePolyline).toBeNull();
    expect(summary.splits).toEqual([]);
  });
});

describe('the split bound', () => {
  const ride = (samples: number, metresPerSample: number) => {
    const time = Array.from({ length: samples }, (_, i) => i * 10);
    return parseStream(gz({ format: STREAM_FORMAT, time, distance: time.map((_, i) => i * metresPerSample) }));
  };

  it('derives splits within the bound', () => {
    expect(summarizeStream(ride(1000, 100), 'ride').splits).toHaveLength(100);
  });

  it('derives none beyond the split count, also from GPS alone', () => {
    const long = ride(1000, ((MAX_SPLITS + 10) * 1000) / 999);
    expect(withinSplitBound(long, 'ride')).toBe(false);
    expect(summarizeStream(long, 'ride').splits).toEqual([]);
    // 1,000 km due north from GPS positions only.
    const time = Array.from({ length: 1000 }, (_, i) => i);
    const gps = parseStream(
      gz({ format: STREAM_FORMAT, time, lat: time.map((i) => i * 0.009), lng: time.map(() => 13) }),
    );
    expect(withinSplitBound(gps, 'ride')).toBe(false);
  });

  it('derives none beyond the work bound', () => {
    // 100,000 samples over 150 km: 150 splits × 100,000 samples > 10,000,000.
    expect(withinSplitBound(ride(100_000, 1.5), 'ride')).toBe(false);
  });
});

describe('readBody', () => {
  const body = (headers: Record<string, string> = {}) => {
    const stream = new PassThrough() as PassThrough & { headers: Record<string, string> };
    stream.headers = headers;
    return stream;
  };
  const codeOf = (promise: Promise<unknown>) =>
    promise.then(
      () => 'none',
      (error: unknown) => (error instanceof ProblemException ? error.code : 'other'),
    );

  it('returns the whole body within the limit', async () => {
    const req = body();
    const read = readBody(req as unknown as IncomingMessage, 10, 1000);
    req.end(Buffer.from('abc'));
    expect((await read).toString()).toBe('abc');
  });

  it('drains a body over the limit to its end, then answers 413', async () => {
    const req = body();
    let closed = false;
    const read = codeOf(readBody(req as unknown as IncomingMessage, 4, 1000, () => (closed = true)));
    req.write(Buffer.alloc(8));
    req.end(Buffer.alloc(8));
    expect(await read).toBe('payload_too_large');
    expect(closed).toBe(false);
  });

  it('answers 413 right away beyond the drain limit, and closes the connection', async () => {
    let closed = false;
    const declared = body({ 'content-length': '1000' });
    expect(await codeOf(readBody(declared as unknown as IncomingMessage, 4, 1000, () => (closed = true), 16))).toBe(
      'payload_too_large',
    );
    expect(closed).toBe(true);
  });

  it('answers 408 to a client that is too slow', async () => {
    let closed = false;
    const req = body();
    req.write(Buffer.from('a'));
    expect(await codeOf(readBody(req as unknown as IncomingMessage, 10, 20, () => (closed = true)))).toBe(
      'request_timeout',
    );
    expect(closed).toBe(true);
  });
});
