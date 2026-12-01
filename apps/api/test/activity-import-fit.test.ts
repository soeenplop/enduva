import { readFileSync } from 'node:fs';

import { ACTIVITY_IMPORT_MAX_BYTES } from '@enduva/contracts';
import { FitBaseType, FitEncoder } from 'fit-file-parser';
import { describe, expect, it } from 'vitest';

import { parseActivityFile } from '../src/activity-import/parse.js';
import { ImportError, toActivity } from '../src/activity-import/parsed.js';
import { isValidStream } from '../src/activities/stream-validation.js';

// The synthetic fixtures and how they were made: test/fixtures/activity-import/README.md.
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/activity-import/${name}`, import.meta.url)));
const parse = (bytes: Uint8Array) => parseActivityFile(bytes, { timeZone: 'Europe/Berlin' });

async function failure(bytes: Uint8Array): Promise<string> {
  const error: unknown = await parse(bytes).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImportError);
  return (error as ImportError).code;
}

describe('FIT fixture files', () => {
  it('Garmin Forerunner FIT: a run with five device laps, enhanced speed and altitude', async () => {
    const { format, data, stream } = await parse(fixture('garmin-forerunner-run.fit'));
    expect(format).toBe('fit');
    expect(data).toMatchObject({
      sport: 'run',
      subType: null,
      startedAt: '2026-06-01T06:00:00.000Z',
      timeZone: 'Europe/Berlin',
      durationS: 1500,
      movingTimeS: 1500,
      distanceM: 4985.3,
      elevationGainM: 24,
      avgHeartRate: 143,
      maxHeartRate: 153,
      avgSpeedMps: 3.324,
      maxSpeedMps: 3.55,
      avgCadence: 172, // 86 strides per minute
      energyKcal: 312,
      source: 'fit',
      externalId: 'fit:garmin:3400000001:1780293600',
      device: 'Garmin Forerunner',
    });
    expect(data.laps).toHaveLength(5);
    expect(data.laps[0]).toEqual({
      index: 0,
      kind: 'device_lap',
      startOffsetS: 0,
      durationS: 290,
      distanceM: 1001.9,
      avgHeartRate: 124,
      avgSpeedMps: 3.455,
    });
    expect(data.laps.at(-1)!.startOffsetS + data.laps.at(-1)!.durationS).toBe(1500);
    expect(stream.time).toHaveLength(1501);
    expect(Object.keys(stream).sort()).toEqual(
      ['altitude', 'cadence', 'distance', 'format', 'heartRate', 'lat', 'lng', 'speed', 'time'].sort(),
    );
    expect(stream.speed![1]).toBeCloseTo(3.303, 3);
    expect(stream.distance!.at(-1)).toBeCloseTo(4985.33, 1);
    expect(isValidStream(stream)).toBe(true);
  });

  it('Wahoo ELEMNT FIT: a road ride with power and a paused timer', async () => {
    const { data, stream } = await parse(fixture('wahoo-elemnt-ride.fit'));
    expect(data).toMatchObject({
      sport: 'ride',
      subType: 'road',
      durationS: 1200,
      movingTimeS: 1110, // 90 s paused
      distanceM: 8811.8,
      avgCadence: 88, // revolutions per minute, not doubled
      externalId: 'fit:wahoo_fitness:1200345:1780293600',
      device: 'Wahoo',
    });
    expect(data.laps).toHaveLength(1);
    expect(stream.power).toBeDefined();
    // No samples while the timer was stopped: a recording gap in the stream.
    const gap = stream.time.findIndex((t, i) => i > 0 && t - stream.time[i - 1]! > 60);
    expect(stream.time.slice(gap - 1, gap + 1)).toEqual([420, 510]);
    expect(isValidStream(stream)).toBe(true);
  });

  it('COROS FIT: a trail run with smart recording', async () => {
    const { data, stream } = await parse(fixture('coros-pace-trail-run.fit'));
    expect(data).toMatchObject({
      sport: 'run',
      subType: 'trail',
      durationS: 900,
      distanceM: 2526.5,
      externalId: 'fit:coros:77001:1780293600',
      device: 'COROS',
    });
    expect(data.laps.map((l) => l.startOffsetS)).toEqual([0, 450]);
    // Samples every 1–3 s are kept as they are.
    expect(stream.time.slice(0, 4)).toEqual([0, 1, 3, 4]);
    expect(stream.time.at(-1)).toBe(900);
  });
});

describe('pool swims', () => {
  it('builds the stream and laps of a pool swim from its Length messages', async () => {
    const { data, stream } = await parse(fixture('garmin-pool-swim.fit'));
    expect(data).toMatchObject({ sport: 'swim_pool', subType: null, durationS: 678, distanceM: 500 });
    // 20 active lengths of 25 m; the two idle rests are no lengths.
    const lengths = data.laps.filter((lap) => lap.kind === 'pool_length');
    expect(lengths).toHaveLength(20);
    expect(lengths[0]).toMatchObject({ startOffsetS: 0, durationS: 28, distanceM: 25 });
    expect(data.laps.filter((lap) => lap.kind === 'device_lap')).toHaveLength(2);
    expect(stream.time).toHaveLength(21);
    expect(stream.distance!.at(-1)).toBe(500);
    expect(isValidStream(stream)).toBe(true);
  });
});

describe('multisport files', () => {
  it('refuses a FIT file with more than one session instead of merging the legs', async () => {
    const start = FitEncoder.toFitTimestamp(new Date('2026-06-01T06:00:00Z'));
    const u32 = (number: number, value: number) => ({ number, size: 4, baseType: FitBaseType.Uint32, value });
    const en = (number: number, value: number) => ({ number, size: 1, baseType: FitBaseType.Enum, value });
    const encoder = new FitEncoder().writeMessage(0, [en(0, 4)]);
    for (let t = 0; t < 120; t++) encoder.writeMessage(20, [u32(253, start + t)], 1);
    encoder
      .writeMessage(18, [u32(253, start + 60), u32(2, start), en(5, 1), u32(7, 60_000)], 2) // run
      .writeMessage(18, [u32(253, start + 120), u32(2, start + 60), en(5, 2), u32(7, 60_000)], 2); // ride
    expect(await failure(encoder.close())).toBe('multiple_sessions');
  });
});

describe('long activities', () => {
  it('builds streams of 100,000 samples without exceeding the argument limit', () => {
    const samples = Array.from({ length: 100_000 }, (_, i) => ({ at: i * 1000, heartRate: 100 + (i % 50) }));
    const { data, stream } = toActivity(
      {
        sport: 'run',
        subType: null,
        samples,
        laps: [],
        totals: {},
        title: null,
        device: null,
        externalId: null,
        barometric: false,
      },
      { format: 'fit', timeZone: 'UTC', contentHash: '0'.repeat(64) },
    );
    expect(stream.time).toHaveLength(100_000);
    expect(data.maxHeartRate).toBe(149);
  });
});

describe('malformed FIT files', () => {
  it('refuses files over the size limit before parsing', async () => {
    expect(await failure(new Uint8Array(ACTIVITY_IMPORT_MAX_BYTES + 1))).toBe('too_large');
  });

  const garmin = fixture('garmin-forerunner-run.fit');

  it('refuses FIT files with a bad checksum, truncated or not FIT at all', async () => {
    const corrupt = garmin.slice();
    corrupt[500] = corrupt[500]! ^ 0xff;
    expect(await failure(corrupt)).toBe('invalid_file');
    expect(await failure(garmin.slice(0, garmin.length - 100))).toBe('invalid_file');
    expect(await failure(garmin.slice(0, 12))).toBe('invalid_file');
    const random = new Uint8Array(4096).map((_, i) => (i * 7919) % 251);
    expect(await failure(random)).toBe('invalid_file');
  });

  it('refuses FIT files of other sports and of other file types', async () => {
    const encoder = (fileType: number, sport: number) =>
      new FitEncoder()
        .writeMessage(0, [{ number: 0, size: 1, baseType: FitBaseType.Enum, value: fileType }])
        .writeMessage(
          18,
          [
            { number: 2, size: 4, baseType: FitBaseType.Uint32, value: FitEncoder.toFitTimestamp(new Date()) },
            { number: 5, size: 1, baseType: FitBaseType.Enum, value: sport },
          ],
          1,
        )
        .close();
    expect(await failure(encoder(4, 4 /* fitness_equipment */))).toBe('unsupported_sport');
    expect(await failure(encoder(6 /* course */, 1))).toBe('no_activity');
    expect(await failure(encoder(4, 1))).toBe('no_activity'); // a run without records
  });
});
