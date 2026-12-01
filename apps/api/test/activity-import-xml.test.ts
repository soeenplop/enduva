import { readFileSync } from 'node:fs';

import { ACTIVITY_IMPORT_MAX_BYTES } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';

import { parseActivityFile } from '../src/activity-import/parse.js';
import { ImportError } from '../src/activity-import/parsed.js';

// The synthetic fixtures and how they were made: test/fixtures/activity-import/README.md.
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`fixtures/activity-import/${name}`, import.meta.url)));
const parse = (bytes: Uint8Array) => parseActivityFile(bytes, { timeZone: 'Europe/Berlin' });
const xml = (body: string) => new TextEncoder().encode(body);

async function failure(bytes: Uint8Array): Promise<string> {
  const error: unknown = await parse(bytes).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImportError);
  return (error as ImportError).code;
}

describe('GPX and TCX fixture files', () => {
  it('starts a TCX activity at its first lap when the first trackpoint comes later', async () => {
    const at = (s: number) => new Date(Date.parse('2026-06-01T06:00:00Z') + s * 1000).toISOString();
    const point = (s: number, d: number) =>
      `<Trackpoint><Time>${at(s)}</Time><DistanceMeters>${d}</DistanceMeters></Trackpoint>`;
    const { data, stream } = await parse(
      xml(`<TrainingCenterDatabase><Activities><Activity Sport="Running"><Id>${at(0)}</Id>
        <Lap StartTime="${at(0)}"><TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>200</DistanceMeters>
          <Track>${point(5, 10)}${point(30, 100)}${point(60, 200)}</Track></Lap>
        </Activity></Activities></TrainingCenterDatabase>`),
    );
    expect(data.startedAt).toBe(at(0));
    expect(data.durationS).toBe(60);
    expect(data.laps[0]).toMatchObject({ startOffsetS: 0, durationS: 60 });
    expect(stream.time).toEqual([5, 30, 60]);
  });

  it('GPX: a hike with TrackPointExtension heart rate and cadence; totals derived from the stream', async () => {
    const { format, data, stream } = await parse(fixture('hike.gpx'));
    expect(format).toBe('gpx');
    expect(data).toMatchObject({
      sport: 'hike',
      title: 'Evening hike & view',
      durationS: 1200,
      maxHeartRate: 133,
      source: 'gpx',
      device: null,
      laps: [],
    });
    // 1.3 m/s for 1200 s, measured from the GPS track.
    expect(data.distanceM).toBeGreaterThan(1500);
    expect(data.distanceM).toBeLessThan(1600);
    expect(data.externalId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(stream.time.slice(0, 3)).toEqual([0, 2, 4]);
    expect(stream.cadence![0]).toBe(104);
    expect(stream.distance).toBeUndefined();
  });

  it('TCX: a run with two laps, extension speed and run cadence', async () => {
    const { format, data, stream } = await parse(fixture('run.tcx'));
    expect(format).toBe('tcx');
    expect(data).toMatchObject({
      sport: 'run',
      durationS: 600,
      movingTimeS: 600,
      distanceM: 1814.1,
      maxSpeedMps: 3.2,
      avgCadence: 170,
      energyKcal: 114,
      source: 'tcx',
      device: 'Forerunner',
    });
    expect(data.laps.map((l) => [l.startOffsetS, l.durationS])).toEqual([
      [0, 300],
      [300, 300],
    ]);
    expect(stream.speed).toHaveLength(601);
  });

  it('identifies a file by its content when the source has no id of its own', async () => {
    const a = await parse(fixture('hike.gpx'));
    const b = await parse(fixture('hike.gpx'));
    expect(a.data.externalId).toBe(b.data.externalId);
  });
});

describe('hostile and malformed XML', () => {
  const gpx = (inner: string, prolog = '') =>
    xml(`<?xml version="1.0"?>${prolog}<gpx version="1.1"><trk><trkseg>${inner}</trkseg></trk></gpx>`);
  const point = '<trkpt lat="52.5" lon="13.4"><time>2026-06-01T06:00:00Z</time></trkpt>';

  it('refuses any DOCTYPE: XXE, billion laughs and plain DTDs', async () => {
    const xxe = gpx(
      `<trkpt lat="1" lon="1"><name>&xxe;</name></trkpt>`,
      '<!DOCTYPE gpx [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>',
    );
    const laughs = gpx(
      `<trkpt lat="1" lon="1"><name>&lol9;</name></trkpt>`,
      `<!DOCTYPE gpx [<!ENTITY lol "lol">${Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i === 0 ? '' : i};`.repeat(10)}">`).join('')}]>`,
    );
    expect(await failure(xxe)).toBe('invalid_file');
    expect(await failure(laughs)).toBe('invalid_file');
    expect(await failure(gpx(point, '<!doctype gpx>'))).toBe('invalid_file');
    expect(await failure(gpx(point, '<!-- x --><!ENTITY a "b">'))).toBe('invalid_file');
  });

  it('leaves entity references unexpanded', async () => {
    const { data } = await parse(
      xml(`<gpx><trk><name>a &amp; &#x42; &unknown;</name><trkseg>${point}</trkseg></trk></gpx>`),
    );
    expect(data.title).toBe('a & B &unknown;');
  });

  it('refuses an oversized document before parsing it', async () => {
    expect(await failure(xml(`<gpx>${' '.repeat(ACTIVITY_IMPORT_MAX_BYTES)}</gpx>`))).toBe('too_large');
  });

  it('refuses unknown, non-UTF-8 and deeply nested documents', async () => {
    expect(await failure(xml('<kml><Document/></kml>'))).toBe('invalid_file');
    expect(await failure(xml('just text'))).toBe('invalid_file');
    expect(await failure(new Uint8Array([0x3c, 0x67, 0x70, 0x78, 0xff, 0xfe, 0x3e]))).toBe('invalid_file');
    expect(await failure(xml(`<gpx>${'<a>'.repeat(200_000)}</gpx>`))).toBe('invalid_file');
  });

  it('refuses truncated and otherwise malformed documents', async () => {
    const full = new TextDecoder().decode(fixture('hike.gpx'));
    expect(await failure(xml(full.replace(/<\/gpx>\s*$/, '')))).toBe('invalid_file'); // outer end tag missing
    expect(await failure(xml(full.slice(0, Math.floor(full.length / 2))))).toBe('invalid_file');
    expect(await failure(gpx(`<trkpt lat="1" lon="1"><time>2026-06-01T06:00:00Z</time></trkseg>`))).toBe(
      'invalid_file',
    );
    expect(await failure(xml(`<gpx></gpx><gpx></gpx>`))).toBe('invalid_file'); // two roots
    expect(await failure(xml(`<gpx></gpx>trailing`))).toBe('invalid_file');
    expect(await failure(xml(`<gpx><a b=1/></gpx>`))).toBe('invalid_file'); // unquoted attribute
    // Comments, CDATA, processing instructions and `>` in text stay fine.
    const { data } = await parse(
      xml(
        `<?xml version="1.0"?><!-- c --><gpx><trk><name><![CDATA[a<b]]> > c</name><trkseg>${point}</trkseg></trk></gpx>`,
      ),
    );
    expect(data.sport).toBeDefined();
  });

  it('refuses tracks without times (routes, courses) as no activity', async () => {
    expect(await failure(gpx('<trkpt lat="52.5" lon="13.4"/>'))).toBe('no_activity');
    expect(await failure(xml('<TrainingCenterDatabase><Activities/></TrainingCenterDatabase>'))).toBe('no_activity');
  });

  it('drops out-of-range values instead of storing them', async () => {
    const { stream } = await parse(
      gpx(
        `<trkpt lat="95" lon="13.4"><ele>99999</ele><time>2026-06-01T06:00:00Z</time></trkpt>
         <trkpt lat="52.5" lon="13.4"><ele>40</ele><time>2026-06-01T06:00:01Z</time>
           <extensions><hr>900</hr></extensions></trkpt>`,
      ),
    );
    expect(stream.lat).toEqual([null, 52.5]);
    expect(stream.altitude).toEqual([null, 40]);
    expect(stream.heartRate).toBeUndefined();
  });
});
