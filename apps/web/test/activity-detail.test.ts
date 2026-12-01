import type { Activity } from '@enduva/api-client';
import { encodePolyline } from '@enduva/domain';
import { describe, expect, it } from 'vitest';
import { activityChanges } from '../src/activities/ActivityEditPanel';
import {
  buildChartGeometry,
  buildChartSeries,
  buildLapRows,
  buildSplitRows,
  nearestPointIndex,
} from '../src/activities/charts';
import { formatCadence, formatEnergy, formatFullStart, formatSegmentPace, paceUnitM } from '../src/activities/format';
import { buildFirstPartyMapRequest, decodeRoute, projectRouteSvg, routeBounds } from '../src/activities/map';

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

  it('enforces the first-party tile proxy origin and no-referrer policy', () => {
    const allowed = 'https://tiles.enduva.de';
    expect(buildFirstPartyMapRequest('https://tiles.enduva.de/styles/liberty', allowed)).toEqual({
      url: 'https://tiles.enduva.de/styles/liberty',
      referrerPolicy: 'no-referrer',
    });
    expect(buildFirstPartyMapRequest('https://tiles.enduva.de/planet/v1/12/2199/1343.pbf', allowed)).toEqual({
      url: 'https://tiles.enduva.de/planet/v1/12/2199/1343.pbf',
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
    // 4.0 m/s -> 250 s/km (fastest), 3.333 m/s -> ~300 s/km (slowest).
    expect(pace.min).toBeCloseTo(250, 1);
    expect(pace.max).toBeCloseTo(300, 0);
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

  it('projects chart geometry with inverted Y for pace and finds nearest index', () => {
    const [pace] = buildChartSeries(preview, 'run');
    const geo = buildChartGeometry(pace!, { width: 640, height: 150, left: 50, right: 10, top: 10, bottom: 20 });
    expect(geo.linePath.startsWith('M')).toBe(true);
    expect(geo.areaPath.endsWith('Z')).toBe(true);
    // Faster pace (last point, 250 s/km) should be drawn higher (smaller y) than slower first point (300 s/km).
    expect(geo.plotted.at(-1)!.y).toBeLessThan(geo.plotted[0]!.y);
    expect(nearestPointIndex(geo.plotted, geo.plotted[1]!.x + 1)).toBe(1);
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
    expect(formatSegmentPace(1000, 278, 'run', 'en')).toBe('4:38 /km');
    expect(formatSegmentPace(1000, 120, 'ride', 'en')).toBe('30.0 km/h');
    expect(formatSegmentPace(100, 115, 'swim_pool', 'en')).toBe('1:55 /100 m');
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
