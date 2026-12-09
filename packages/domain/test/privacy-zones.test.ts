import { describe, expect, test } from 'vitest';

import {
  decodePolyline,
  distanceToSegmentMetres,
  encodePolyline,
  haversineMetres,
  isPointInPrivacyZone,
  type LatLng,
  type PrivacyZoneArea,
  redactRoute,
  segmentIntersectsPrivacyZone,
} from '../src/index.js';

// Berlin center reference (~52.52 N): 0.001 deg lat ≈ 111.2 m, 0.001 deg lng ≈ 67.7 m.
const HOME: LatLng = [52.52, 13.4];
const HOME_ZONE: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 300 };

/** Moves north by roughly `metres` from a reference point. */
function offsetNorth([lat, lng]: LatLng, metres: number): LatLng {
  return [lat + metres / 111_195, lng];
}

/** Moves east by roughly `metres` from a reference point at its latitude. */
function offsetEast([lat, lng]: LatLng, metres: number): LatLng {
  return [lat, lng + metres / (111_195 * Math.cos((lat * Math.PI) / 180))];
}

describe('redactRoute', () => {
  test('keeps the entire route intact as one segment when there are no privacy zones', () => {
    const points: LatLng[] = [HOME, offsetNorth(HOME, 500), offsetNorth(HOME, 1000)];
    const result = redactRoute(points, []);

    expect(result.segments).toEqual([points]);
    expect(result.segmentPolylines).toHaveLength(1);
    expect(result.pointCount).toBe(3);
    expect(result.redactedPointCount).toBe(0);
    expect(result.bounds).toEqual({
      minLat: points[0]![0],
      maxLat: points[2]![0],
      minLng: HOME[1],
      maxLng: HOME[1],
    });
  });

  test('redacts both ends of a loop route starting and ending in the home zone', () => {
    // 0 m -> 200 m -> 500 m -> (500 m N, 500 m E) -> (200 m N, 500 m E) -> 200 m E -> 0 m
    const p0 = HOME; // 0 m (inside)
    const p1 = offsetNorth(HOME, 200); // 200 m (inside)
    const p2 = offsetNorth(HOME, 500); // 500 m (outside)
    const p3 = offsetEast(offsetNorth(HOME, 500), 500); // ~707 m (outside)
    const p4 = offsetEast(offsetNorth(HOME, 200), 500); // ~538 m (outside)
    const p5 = offsetEast(HOME, 200); // 200 m (inside)
    const p6 = HOME; // 0 m (inside)

    const result = redactRoute([p0, p1, p2, p3, p4, p5, p6], [HOME_ZONE]);

    expect(result.segments).toEqual([[p2, p3, p4]]);
    expect(result.segmentPolylines).toHaveLength(1);
    expect(result.pointCount).toBe(7);
    expect(result.redactedPointCount).toBe(4);
    expect(result.bounds).toEqual({
      minLat: p4[0],
      maxLat: p2[0],
      minLng: p2[1],
      maxLng: p3[1],
    });
    // Decoded polyline contains zero points inside the home zone.
    const decoded = decodePolyline(result.segmentPolylines[0]!);
    expect(decoded).toHaveLength(3);
    for (const point of decoded) {
      expect(haversineMetres(point[0], point[1], HOME[0], HOME[1])).toBeGreaterThan(HOME_ZONE.radiusM);
    }
  });

  test('splits an out-and-back route that passes through a mid-route work zone without bridging', () => {
    const workCenter = offsetNorth(HOME, 1500);
    const workZone: PrivacyZoneArea = { centerLat: workCenter[0], centerLng: workCenter[1], radiusM: 250 };

    // Outbound: 0, 200 (home), 600, 900 (seg 1), 1400, 1500, 1600 (work), 2000, 2400 (turnaround, seg 2)
    // Inbound: 2000 (seg 2 continues), 1600, 1500, 1400 (work), 900, 600 (seg 3), 200, 0 (home)
    const distances = [0, 200, 600, 900, 1400, 1500, 1600, 2000, 2400, 2000, 1600, 1500, 1400, 900, 600, 200, 0];
    const points = distances.map((d) => offsetNorth(HOME, d));

    const result = redactRoute(points, [HOME_ZONE, workZone]);

    expect(result.segments).toHaveLength(3);
    expect(result.segments[0]).toEqual([points[2], points[3]]);
    expect(result.segments[1]).toEqual([points[7], points[8], points[9]]);
    expect(result.segments[2]).toEqual([points[13], points[14]]);
    expect(result.segmentPolylines).toHaveLength(3);
    expect(result.pointCount).toBe(17);
    expect(result.redactedPointCount).toBe(10);
    // Bounds strictly span surviving points (600 m .. 2400 m), never reaching 0 m (home).
    expect(result.bounds).toEqual({
      minLat: points[2]![0],
      maxLat: points[8]![0],
      minLng: HOME[1],
      maxLng: HOME[1],
    });
  });

  test('splits a route passing through a mid-route privacy zone into two segments', () => {
    const midCenter = offsetNorth(HOME, 1000);
    const midZone: PrivacyZoneArea = { centerLat: midCenter[0], centerLng: midCenter[1], radiusM: 200 };
    const points = [0, 300, 600, 900, 1000, 1100, 1400, 1700, 2000].map((d) => offsetNorth(HOME, d));

    const result = redactRoute(points, [midZone]);

    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toEqual(points.slice(0, 3));
    expect(result.segments[1]).toEqual(points.slice(6, 9));
    expect(result.segmentPolylines).toHaveLength(2);
    expect(result.redactedPointCount).toBe(3);
  });

  test('drops degenerate 1-point surviving runs so isolated fixes near boundaries never leak', () => {
    const zoneA: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 300 };
    const zoneBCenter = offsetNorth(HOME, 800);
    const zoneB: PrivacyZoneArea = { centerLat: zoneBCenter[0], centerLng: zoneBCenter[1], radiusM: 300 };

    // 0 m (in A), 450 m (single isolated point between A and B!), 700 m (in B), 1200 m, 1500 m (surviving segment)
    const points = [0, 450, 700, 1200, 1500].map((d) => offsetNorth(HOME, d));
    const result = redactRoute(points, [zoneA, zoneB]);

    expect(result.segments).toEqual([[points[3], points[4]]]);
    expect(result.segmentPolylines).toHaveLength(1);
    expect(result.pointCount).toBe(5);
    expect(result.redactedPointCount).toBe(3);
    // Bounds must NOT include the dropped isolated point at 450 m.
    expect(result.bounds!.minLat).toBe(points[3]![0]);
    expect(result.bounds!.maxLat).toBe(points[4]![0]);
  });

  test('handles overlapping privacy zones cleanly', () => {
    const zone1: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 400 };
    const center2 = offsetNorth(HOME, 500);
    const zone2: PrivacyZoneArea = { centerLat: center2[0], centerLng: center2[1], radiusM: 400 };

    const points = [0, 300, 500, 800, 1000, 1300].map((d) => offsetNorth(HOME, d));
    const result = redactRoute(points, [zone1, zone2]);

    expect(result.segments).toEqual([[points[4], points[5]]]);
    expect(result.redactedPointCount).toBe(4);
  });

  test('returns empty segments and null bounds when the entire route is inside a privacy zone', () => {
    const points = [0, 50, 100, 150, 200].map((d) => offsetNorth(HOME, d));
    const result = redactRoute(points, [HOME_ZONE]);

    expect(result).toEqual({
      segments: [],
      segmentPolylines: [],
      bounds: null,
      pointCount: 5,
      redactedPointCount: 5,
    });
  });

  test('handles empty input and single-point input', () => {
    expect(redactRoute([], [HOME_ZONE])).toEqual({
      segments: [],
      segmentPolylines: [],
      bounds: null,
      pointCount: 0,
      redactedPointCount: 0,
    });
    expect(redactRoute([offsetNorth(HOME, 1000)], [])).toEqual({
      segments: [],
      segmentPolylines: [],
      bounds: null,
      pointCount: 1,
      redactedPointCount: 1,
    });
  });

  test('excludes points lying exactly on the zone boundary (distance <= radiusM)', () => {
    const target = offsetNorth(HOME, 500);
    const exactDistance = haversineMetres(HOME[0], HOME[1], target[0], target[1]);
    const boundaryZone: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: exactDistance };

    expect(isPointInPrivacyZone(target, [boundaryZone])).toBe(true);
    expect(isPointInPrivacyZone(offsetNorth(target, 1), [boundaryZone])).toBe(false);
  });

  test('splits when consecutive outside fixes cross a 100 m privacy zone without any point inside', () => {
    const zoneCenter = offsetNorth(HOME, 500);
    const smallZone: PrivacyZoneArea = { centerLat: zoneCenter[0], centerLng: zoneCenter[1], radiusM: 100 };

    // South fixes: 200 m and 350 m (150 m from zone center -> outside)
    // North fixes: 650 m and 800 m (150 m from zone center -> outside)
    // Edge (350 m -> 650 m) crosses directly through the 100 m zone center!
    const points = [200, 350, 650, 800].map((d) => offsetNorth(HOME, d));
    for (const p of points) expect(isPointInPrivacyZone(p, [smallZone])).toBe(false);

    const result = redactRoute(points, [smallZone]);

    expect(result.segments).toEqual([
      [points[0], points[1]],
      [points[2], points[3]],
    ]);
    expect(result.segmentPolylines).toHaveLength(2);
    expect(result.pointCount).toBe(4);
    expect(result.redactedPointCount).toBe(0);
    // Neither decoded polyline segment crosses the zone.
    for (const poly of result.segmentPolylines) {
      const decoded = decodePolyline(poly);
      for (let i = 1; i < decoded.length; i++) {
        expect(segmentIntersectsPrivacyZone(decoded[i - 1]!, decoded[i]!, [smallZone])).toBe(false);
      }
    }
  });

  test('drops a 2-point route whose only edge crosses a 100 m privacy zone', () => {
    const smallZone: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 100 };
    const south = offsetNorth(HOME, -150);
    const north = offsetNorth(HOME, 150);

    const result = redactRoute([south, north], [smallZone]);
    expect(result).toEqual({
      segments: [],
      segmentPolylines: [],
      bounds: null,
      pointCount: 2,
      redactedPointCount: 2,
    });
  });

  test('splits a chord that clips through a zone even though both endpoints are outside', () => {
    const smallZone: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 100 };
    // Two points at (-80 m E, 80 m N) and (+80 m E, 80 m N): each is ~113 m from HOME (outside),
    // while the chord passes 80 m north of HOME (inside the 100 m zone).
    const west = offsetEast(offsetNorth(HOME, 80), -80);
    const farWest = offsetEast(offsetNorth(HOME, 80), -200);
    const east = offsetEast(offsetNorth(HOME, 80), 80);
    const farEast = offsetEast(offsetNorth(HOME, 80), 200);

    expect(haversineMetres(west[0], west[1], HOME[0], HOME[1])).toBeGreaterThan(100);
    expect(haversineMetres(east[0], east[1], HOME[0], HOME[1])).toBeGreaterThan(100);
    expect(distanceToSegmentMetres(HOME, west, east)).toBeLessThan(100);

    const result = redactRoute([farWest, west, east, farEast], [smallZone]);
    expect(result.segments).toEqual([
      [farWest, west],
      [east, farEast],
    ]);
  });

  test('splits edges grazing within precision-5 rounding margin and handles antimeridian crossings', () => {
    // Tangent edge passing 100.3 m north of a 100 m zone (within ~0.79 m precision-5 rounding margin).
    const smallZone: PrivacyZoneArea = { centerLat: HOME[0], centerLng: HOME[1], radiusM: 100 };
    const p1 = offsetEast(offsetNorth(HOME, 100.3), -200);
    const p2 = offsetEast(offsetNorth(HOME, 100.3), -100);
    const p3 = offsetEast(offsetNorth(HOME, 100.3), 100);
    const p4 = offsetEast(offsetNorth(HOME, 100.3), 200);
    const grazing = redactRoute([p1, p2, p3, p4], [smallZone]);
    expect(grazing.segments).toEqual([
      [p1, p2],
      [p3, p4],
    ]);

    // Antimeridian crossing: west of 180° (+179.998) to east of 180° (-179.998) across a 100 m zone at 180°.
    const antiZone: PrivacyZoneArea = { centerLat: 0, centerLng: 180, radiusM: 100 };
    const antiPoints: LatLng[] = [
      [0, 179.996],
      [0, 179.998],
      [0, -179.998],
      [0, -179.996],
    ];
    expect(redactRoute(antiPoints, [antiZone]).segments).toEqual([
      [antiPoints[0], antiPoints[1]],
      [antiPoints[2], antiPoints[3]],
    ]);
  });

  test('splits a nearly antipodal edge that crosses a zone only after polyline rounding', () => {
    const zone: PrivacyZoneArea = { centerLat: 0, centerLng: 90, radiusM: 100 };
    const start: LatLng = [0, 0];
    const end: LatLng = [0.000004, 179.99999];
    const before: LatLng = [0, -0.01];
    const after: LatLng = [0, 179.99];
    const [roundedStart, roundedEnd] = decodePolyline(encodePolyline([start, end]));

    expect(distanceToSegmentMetres([zone.centerLat, zone.centerLng], start, end)).toBeGreaterThan(101);
    expect(segmentIntersectsPrivacyZone(roundedStart!, roundedEnd!, [zone])).toBe(true);

    const result = redactRoute([before, start, end, after], [zone]);
    expect(result.segments).toEqual([
      [before, start],
      [end, after],
    ]);
    expect(result.segmentPolylines).toEqual([encodePolyline([before, start]), encodePolyline([end, after])]);
  });
});
