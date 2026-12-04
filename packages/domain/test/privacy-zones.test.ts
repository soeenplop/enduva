import { describe, expect, test } from 'vitest';

import {
  decodePolyline,
  haversineMetres,
  isPointInPrivacyZone,
  type LatLng,
  type PrivacyZoneArea,
  redactRoute,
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
});
