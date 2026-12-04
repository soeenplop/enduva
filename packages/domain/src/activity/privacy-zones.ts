import { encodePolyline, type LatLng, POLYLINE_PRECISION } from './polyline.js';
import { haversineMetres } from './stream.js';

/** Circular geographic area around a sensitive location (home, work) hidden from shared routes. */
export interface PrivacyZoneArea {
  readonly centerLat: number;
  readonly centerLng: number;
  readonly radiusM: number;
}

/** Axis-aligned WGS84 bounding box derived strictly from surviving redacted route points. */
export interface RouteBounds {
  readonly minLat: number;
  readonly minLng: number;
  readonly maxLat: number;
  readonly maxLng: number;
}

/**
 * Result of redacting a GPS route against a user's privacy zones.
 *
 * - `segments`: consecutive runs of points outside every privacy zone, with degenerate 1-point runs dropped so a
 *   single isolated fix never leaks near a zone boundary. Gaps across zones are never bridged.
 * - `segmentPolylines`: Google encoded polyline (precision 5) for each surviving segment.
 * - `bounds`: bounding box computed strictly from surviving `segments` points, or `null` when no segment survives.
 * - `pointCount`: total number of input route points evaluated.
 * - `redactedPointCount`: number of input points removed (inside a privacy zone or dropped as an isolated 1-point run).
 */
export interface RedactedRoute {
  readonly segments: readonly (readonly LatLng[])[];
  readonly segmentPolylines: readonly string[];
  readonly bounds: RouteBounds | null;
  readonly pointCount: number;
  readonly redactedPointCount: number;
}

/** True when `point` lies on or inside at least one privacy zone (`haversineMetres <= radiusM`). */
export function isPointInPrivacyZone(point: LatLng, zones: readonly PrivacyZoneArea[]): boolean {
  const [lat, lng] = point;
  for (const zone of zones) {
    if (!Number.isFinite(zone.radiusM) || zone.radiusM < 0) continue;
    if (haversineMetres(lat, lng, zone.centerLat, zone.centerLng) <= zone.radiusM) return true;
  }
  return false;
}

/**
 * Redacts a GPS route against user-defined privacy zones (task 1.10).
 *
 * Excludes every point whose great-circle distance to any zone center is `<= zone.radiusM`, splits consecutive
 * surviving runs into separate multi-line segments without bridging redacted gaps, drops degenerate 1-point segments,
 * encodes each surviving segment as a precision-5 polyline and derives `bounds` strictly from the surviving segment
 * points so map viewports and tile requests never touch redacted areas.
 */
export function redactRoute(
  points: readonly LatLng[],
  zones: readonly PrivacyZoneArea[],
  precision = POLYLINE_PRECISION,
): RedactedRoute {
  const segments: LatLng[][] = [];
  let current: LatLng[] = [];

  const flush = (): void => {
    if (current.length >= 2) segments.push(current);
    current = [];
  };

  for (const point of points) {
    if (isPointInPrivacyZone(point, zones)) {
      flush();
    } else {
      current.push(point);
    }
  }
  flush();

  if (segments.length === 0) {
    return {
      segments: [],
      segmentPolylines: [],
      bounds: null,
      pointCount: points.length,
      redactedPointCount: points.length,
    };
  }

  let minLat = Infinity;
  let minLng = Infinity;
  let maxLat = -Infinity;
  let maxLng = -Infinity;
  let survivingPointCount = 0;

  for (const segment of segments) {
    survivingPointCount += segment.length;
    for (const [lat, lng] of segment) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
  }

  return {
    segments,
    segmentPolylines: segments.map((segment) => encodePolyline(segment, precision)),
    bounds: { minLat, minLng, maxLat, maxLng },
    pointCount: points.length,
    redactedPointCount: points.length - survivingPointCount,
  };
}
