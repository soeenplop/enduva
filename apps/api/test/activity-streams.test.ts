// Stream validation and derived data (ADR-0003), without a database.
import { gunzipSync, gzipSync } from 'node:zlib';

import { STREAM_FORMAT, STREAM_MAX_JSON_BYTES } from '@enduva/contracts';
import { decodePolyline } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import { parseStream, PREVIEW_POINTS, serializeStream, summarizeStream } from '../src/activities/streams.js';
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
    const stored = JSON.parse(gunzipSync(serializeStream(parseStream(gz({ heartRate, ...rest })))).toString()) as object;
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
