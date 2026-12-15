import type { Activity } from '@enduva/api-client';
import { encodePolyline } from '@enduva/domain';
import { describe, expect, it } from 'vitest';
import { activityChanges } from '../src/activities/ActivityEditPanel';
import {
  buildChartGeometry,
  buildChartSeries,
  buildLapRows,
  buildSplitRows,
  clientPointToSvgX,
  nearestPointIndex,
  metricRunLaps,
} from '../src/activities/charts';
import {
  formatCadence,
  formatEnergy,
  formatFullStart,
  formatSegmentPace,
  formatSpeedForSport,
  paceUnitM,
} from '../src/activities/format';
import {
  buildFirstPartyMapRequest,
  decodeRoute,
  fetchFirstPartyMapResource,
  FIRST_PARTY_MAP_PREFIX,
  isAbortError,
  projectRouteSvg,
  routeBounds,
} from '../src/activities/map';

describe('map helpers', () => {
  it('decodes precision-5 polylines into GeoJSON [lng, lat] order and computes bounds', () => {
    const encoded = encodePolyline([
      [52.52, 13.405],
      [52.525, 13.41],
      [52.522, 13.418],
    ]);
    const coords = decodeRoute(encoded);
    expect(coords).toHaveLength(3);
    expect(coords[0]![0]).toBeCloseTo(13.405, 4);
    expect(coords[0]![1]).toBeCloseTo(52.52, 4);

    const bounds = routeBounds(coords);
    expect(bounds).not.toBeNull();
    expect(bounds![0][0]).toBeCloseTo(13.405, 4);
    expect(bounds![0][1]).toBeCloseTo(52.52, 4);
    expect(bounds![1][0]).toBeCloseTo(13.418, 4);
    expect(bounds![1][1]).toBeCloseTo(52.525, 4);
  });

  it('returns empty arrays and null bounds for missing or truncated polylines', () => {
    expect(decodeRoute(null)).toEqual([]);
    expect(decodeRoute(undefined)).toEqual([]);
    expect(decodeRoute('')).toEqual([]);
    expect(decodeRoute('invalid_truncated_')).toEqual([]);
    expect(routeBounds([])).toBeNull();
  });

  it('enforces the first-party tile proxy origin, custom protocol and no-referrer policy', () => {
    const allowed = 'https://tiles.enduva.de';
    expect(buildFirstPartyMapRequest('https://tiles.enduva.de/styles/liberty', allowed)).toEqual({
      url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/styles/liberty`,
      referrerPolicy: 'no-referrer',
    });
    expect(
      buildFirstPartyMapRequest(`${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/styles/liberty`, allowed),
    ).toEqual({
      url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/styles/liberty`,
      referrerPolicy: 'no-referrer',
    });
    expect(buildFirstPartyMapRequest('https://tiles.enduva.de/planet/v1/12/2199/1343.pbf', allowed)).toEqual({
      url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/planet/v1/12/2199/1343.pbf`,
      referrerPolicy: 'no-referrer',
    });
    expect(buildFirstPartyMapRequest('blob:https://app.enduva.de/worker-1', allowed)).toEqual({
      url: 'blob:https://app.enduva.de/worker-1',
      referrerPolicy: 'no-referrer',
    });
    expect(buildFirstPartyMapRequest('data:image/png;base64,abc', allowed).url).toBe('data:image/png;base64,abc');

    expect(() => buildFirstPartyMapRequest('https://tiles.openfreemap.org/styles/liberty', allowed)).toThrow(
      /Blocked non-first-party map request/,
    );
    expect(() => buildFirstPartyMapRequest('https://demotiles.maplibre.org/style.json', allowed)).toThrow(
      /Blocked non-first-party map request/,
    );
    expect(() => buildFirstPartyMapRequest('https://fonts.googleapis.com/css2?family=Inter', allowed)).toThrow(
      /Blocked non-first-party map request/,
    );
  });

  it('fetches first-party map resources with redirect:error, no-referrer, 204 support, and bounded timeout', async () => {
    const allowed = new Set(['https://tiles.enduva.de']);
    let seenInit: RequestInit | undefined;
    const okFetch = (async (_input: unknown, init?: RequestInit) => {
      seenInit = init;
      return new Response(JSON.stringify({ version: 8 }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'max-age=60' },
      });
    }) as unknown as typeof fetch;

    const jsonRes = await fetchFirstPartyMapResource(
      { url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/styles/liberty`, type: 'json' },
      new AbortController(),
      allowed,
      okFetch,
    );
    expect(jsonRes).toEqual({ data: { version: 8 }, cacheControl: 'max-age=60' });
    expect(seenInit?.redirect).toBe('error');
    expect(seenInit?.credentials).toBe('omit');
    expect(seenInit?.referrerPolicy).toBe('no-referrer');

    const emptyFetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    const emptyRes = await fetchFirstPartyMapResource(
      { url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/planet/0/0/0.pbf`, type: 'arrayBuffer' },
      new AbortController(),
      allowed,
      emptyFetch,
    );
    expect(emptyRes.data).toBeInstanceOf(ArrayBuffer);
    expect((emptyRes.data as ArrayBuffer).byteLength).toBe(0);

    const redirectedFetch = (async () =>
      ({
        ok: true,
        status: 200,
        redirected: true,
        url: 'https://third-party.example/evil.pbf',
        headers: new Headers(),
      }) as Response) as unknown as typeof fetch;
    await expect(
      fetchFirstPartyMapResource(
        { url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/planet/0/0/0.pbf`, type: 'arrayBuffer' },
        new AbortController(),
        allowed,
        redirectedFetch,
      ),
    ).rejects.toThrow(/Blocked redirected map request/);

    const hangingFetch = ((_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })) as unknown as typeof fetch;
    await expect(
      fetchFirstPartyMapResource(
        { url: `${FIRST_PARTY_MAP_PREFIX}https://tiles.enduva.de/styles/liberty`, type: 'json' },
        new AbortController(),
        allowed,
        hangingFetch,
        25,
      ),
    ).rejects.toThrow(/timed out/);

    const abortErr = new Error('cancelled');
    abortErr.name = 'AbortError';
    expect(isAbortError(abortErr)).toBe(true);
    expect(isAbortError(new Error('timed out'))).toBe(false);
  });

  it('projects routes into SVG paths with start and finish coordinates', () => {
    expect(projectRouteSvg([], 600, 320)).toBeNull();
    expect(projectRouteSvg([[13.4, 52.5]], 600, 320)).toBeNull();

    const projected = projectRouteSvg(
      [
        [13.4, 52.5],
        [13.41, 52.505],
        [13.42, 52.502],
      ],
      600,
      320,
      20,
    );
    expect(projected).not.toBeNull();
    expect(projected!.path.startsWith('M')).toBe(true);
    expect(projected!.start.x).toBeGreaterThanOrEqual(20);
    expect(projected!.finish.x).toBeLessThanOrEqual(580);
  });
});

describe('charts and splits helpers', () => {
  const preview = {
    speed: { time: [0, 60, 120, 180], values: [0.05, 3.333, 3.6, 4.0] },
    heartRate: { time: [0, 60, 120, 180], values: [130, 152, 160, 168] },
    altitude: { time: [0, 60, 120, 180], values: [40, 48, 55, 52] },
    // Power is out of scope for v1 and must never be charted.
    power: { time: [0, 60, 120, 180], values: [220, 240, 250, 260] },
  };

  it('builds inverted pace, heart rate, and elevation series for runs and omits power', () => {
    const series = buildChartSeries(preview, 'run');
    expect(series.map((s) => s.kind)).toEqual(['pace', 'heartRate', 'elevation']);

    const pace = series[0]!;
    // Standstill sample (0.05 m/s) is filtered out.
    expect(pace.points).toHaveLength(3);
    expect(pace.invertY).toBe(true);
    expect(pace.unitM).toBe(1000);
    expect(pace.avgSource).toBe('sample');
    // 4.0 m/s -> 250 s/km (fastest), 3.333 m/s -> ~300 s/km (slowest).
    expect(pace.min).toBeCloseTo(250, 1);
    expect(pace.max).toBeCloseTo(300, 0);

    // Passing activity summary uses full-activity averages for pace and HR while elevation stays a sample mean.
    const withSummary = buildChartSeries(preview, 'run', {
      pace: { unitM: 1000, seconds: 288 },
      avgSpeedMps: 3.47,
      distanceM: 3200,
      movingTimeS: 920,
      durationS: 960,
      avgHeartRate: 158,
    });
    expect(withSummary[0]!.avg).toBe(288);
    expect(withSummary[0]!.avgSource).toBe('activity');
    expect(withSummary[1]!.avg).toBe(158);
    expect(withSummary[1]!.avgSource).toBe('activity');
    expect(withSummary[2]!.avgSource).toBe('sample');
  });

  it('builds speed in km/h for rides and /100 m pace for swims', () => {
    const ride = buildChartSeries(preview, 'ride');
    expect(ride[0]!.kind).toBe('speed');
    expect(ride[0]!.invertY).toBe(false);
    expect(ride[0]!.max).toBeCloseTo(14.4, 1);

    const swim = buildChartSeries({ speed: { time: [0, 30, 60], values: [0.8, 0.9, 1.0] } }, 'swim_pool');
    expect(swim[0]!.kind).toBe('pace');
    expect(swim[0]!.unitM).toBe(100);
    expect(swim[0]!.min).toBeCloseTo(100, 1);
  });

  it('shows other sports (rowing, padel …) with speed in km/h like rides, never a pace', () => {
    expect(paceUnitM('other')).toBeNull();
    const other = buildChartSeries(preview, 'other');
    expect(other[0]!.kind).toBe('speed');
    expect(other[0]!.invertY).toBe(false);
    expect(formatSpeedForSport(4, 'other', 'en')).toBe('14.4 km/h');
  });

  it('projects chart geometry with inverted Y for pace and finds nearest index', () => {
    const [pace] = buildChartSeries(preview, 'run');
    const geo = buildChartGeometry(pace!, { width: 640, height: 150, left: 50, right: 10, top: 10, bottom: 20 });
    expect(geo.linePath.startsWith('M')).toBe(true);
    expect(geo.areaPath.endsWith('Z')).toBe(true);
    // Faster pace (last point, 250 s/km) should be drawn higher (smaller y) than slower first point (300 s/km).
    expect(geo.plotted.at(-1)!.y).toBeLessThan(geo.plotted[0]!.y);
    expect(nearestPointIndex(geo.plotted, geo.plotted[1]!.x + 1)).toBe(1);
    // Letterboxed SVG (1000x150 box for 640x150 viewBox) has 180px left padding: clientX=180 maps to svgX=0.
    expect(clientPointToSvgX(180, 75, { left: 0, width: 1000, height: 150 }, 640, 150, null)).toBeCloseTo(0, 4);
    expect(clientPointToSvgX(500, 75, { left: 0, width: 1000, height: 150 }, 640, 150, null)).toBeCloseTo(320, 4);
    expect(clientPointToSvgX(820, 75, { left: 0, width: 1000, height: 150 }, 640, 150, null)).toBeCloseTo(640, 4);
  });

  it('handles flat series without NaN coordinates', () => {
    const [flat] = buildChartSeries({ heartRate: { time: [0, 60, 120], values: [150, 150, 150] } }, 'run');
    const geo = buildChartGeometry(flat!, { width: 600, height: 150, left: 50, right: 10, top: 10, bottom: 20 });
    expect(geo.plotted.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
  });

  it('builds split rows highlighting fastest full split rather than a short final remainder', () => {
    const rows = buildSplitRows([
      {
        index: 0,
        startS: 0,
        endS: 300,
        elapsedS: 300,
        movingS: 300,
        distanceM: 1000,
        avgHeartRate: 150,
        maxHeartRate: 160,
      },
      {
        index: 1,
        startS: 300,
        endS: 580,
        elapsedS: 280,
        movingS: 280,
        distanceM: 1000,
        avgHeartRate: 158,
        maxHeartRate: 166,
      },
      {
        index: 2,
        startS: 580,
        endS: 620,
        elapsedS: 40,
        movingS: 40,
        distanceM: 200,
        avgHeartRate: 165,
        maxHeartRate: 170,
      },
    ]);
    expect(rows.map((r) => r.index)).toEqual([1, 2, 3]);
    expect(rows[0]!.isFastest).toBe(false);
    expect(rows[1]!.isFastest).toBe(true);
    expect(rows[2]!.isFastest).toBe(false);
    expect(rows[2]!.barPercent).toBe(100);
  });

  it('keeps kilometre splits and manual markers when Watch mileage covers the same run', () => {
    const lap = (startOffsetS: number, durationS: number, distanceM: number): Activity['laps'][number] => ({
      index: 0,
      kind: 'device_lap',
      startOffsetS,
      durationS,
      distanceM,
      avgHeartRate: null,
      avgSpeedMps: null,
    });
    const sequence = (unit: number, length = 10900) =>
      Array.from({ length: Math.ceil(length / unit) }, (_, i) => {
        const distance = Math.min(unit, length - i * unit);
        return lap((i * unit) / 3, distance / 3, distance);
      });
    const short = [...sequence(1000, 3000), ...sequence(1609.344, 3000)].sort(
      (a, b) => a.startOffsetS - b.startOffsetS,
    );
    expect(metricRunLaps(short).map((row) => row.distanceM)).toEqual([1000, 1000, 1000]);
    const km = sequence(1000);
    const miles = sequence(1609.344);
    const mixed = [...km, ...miles].sort((a, b) => a.startOffsetS - b.startOffsetS);
    expect(mixed).toHaveLength(18);
    const rows = buildLapRows(metricRunLaps(mixed));
    expect(rows.map((row) => row.distanceM)).toEqual([...Array<number>(10).fill(1000), 900]);
    expect(rows.at(-1)?.index).toBe(11);
    const marker = lap(40, 20, 60);
    expect(metricRunLaps([...mixed, marker])).toHaveLength(12);
    expect(metricRunLaps(miles)).toEqual(miles);
    expect(metricRunLaps(mixed.filter((item) => item !== miles[1]))).toHaveLength(17);
  });

  it('builds lap rows from device laps', () => {
    const rows = buildLapRows([
      {
        index: 0,
        kind: 'device_lap',
        startOffsetS: 0,
        durationS: 300,
        distanceM: 1000,
        avgHeartRate: 148,
        avgSpeedMps: null,
      },
      {
        index: 1,
        kind: 'device_lap',
        startOffsetS: 300,
        durationS: 270,
        distanceM: 1000,
        avgHeartRate: 162,
        avgSpeedMps: 3.7,
      },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]!.isFastest).toBe(true);
    expect(rows[0]!.speedMpsValue).toBeCloseTo(1000 / 300, 3);
  });
});

describe('detail format and edit helpers', () => {
  it('formats cadence, energy, segment pace/speed, and full start', () => {
    expect(paceUnitM('run')).toBe(1000);
    expect(paceUnitM('swim_pool')).toBe(100);
    expect(paceUnitM('ride')).toBeNull();
    expect(formatCadence(178.4, 'run')).toBe('178 spm');
    expect(formatCadence(86.2, 'ride')).toBe('86 rpm');
    expect(formatEnergy(842.6, 'en')).toBe('843 kcal');
    expect(formatSegmentPace(1000, 278, 'run', 'en')).toBe('4:38 min/km');
    expect(formatSegmentPace(1000, 120, 'ride', 'en')).toBe('30.0 km/h');
    expect(formatSegmentPace(100, 115, 'swim_pool', 'en')).toBe('1:55 min/100 m');
    expect(formatSpeedForSport(4.0, 'run', 'en')).toBe('4:10 min/km');
    expect(formatSpeedForSport(10.0, 'ride', 'en')).toBe('36.0 km/h');
    expect(formatSpeedForSport(1.0, 'swim_pool', 'en')).toBe('1:40 min/100 m');
    expect(formatSpeedForSport(0, 'run', 'en')).toBeNull();
    expect(formatFullStart('2026-11-29T15:30:00Z', 'en', 'Europe/Berlin')).toContain('16:30');
  });

  it('extracts only changed metadata fields and maps empty strings to null', () => {
    const current = {
      id: crypto.randomUUID(),
      version: 1,
      sport: 'run',
      subType: null,
      startedAt: '2026-11-29T15:30:00Z',
      timeZone: 'Europe/Berlin',
      durationS: 3000,
      movingTimeS: 2950,
      distanceM: 10_000,
      elevationGainM: 120,
      avgHeartRate: 155,
      maxHeartRate: 172,
      avgSpeedMps: 3.39,
      maxSpeedMps: 4.1,
      avgCadence: 176,
      energyKcal: 680,
      rpe: 6,
      title: 'Tempo run',
      description: 'Lake loop',
      privateNotes: 'Tight calf',
      source: 'healthkit',
      externalId: null,
      device: 'Apple Watch',
      pace: { unitM: 1000, seconds: 295 },
      createdAt: '2026-11-29T16:30:00Z',
      updatedAt: '2026-11-29T16:30:00Z',
      laps: [],
    } satisfies Activity;

    const unchanged = new FormData();
    unchanged.set('sport', 'run');
    unchanged.set('title', 'Tempo run');
    unchanged.set('description', 'Lake loop');
    unchanged.set('privateNotes', 'Tight calf');
    unchanged.set('rpe', '6');
    expect(activityChanges(unchanged, current)).toEqual({});

    const edited = new FormData();
    edited.set('sport', 'hike');
    edited.set('title', '  Ridge hike  ');
    edited.set('description', '   ');
    edited.set('privateNotes', 'Felt strong');
    edited.set('rpe', '');
    expect(activityChanges(edited, current)).toEqual({
      sport: 'hike',
      title: 'Ridge hike',
      description: null,
      privateNotes: 'Felt strong',
      rpe: null,
    });
  });
});
