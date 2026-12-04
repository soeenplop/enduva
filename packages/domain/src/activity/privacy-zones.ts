import { encodePolyline, type LatLng, POLYLINE_PRECISION } from './polyline.js';
import { haversineMetres } from './stream.js';

/** Mean Earth radius (IUGG) in metres, matching `haversineMetres`. */
const EARTH_RADIUS_M = 6_371_008.8;
const DEG_TO_RAD = Math.PI / 180;

type Vec3 = readonly [number, number, number];

function toUnitVector([lat, lng]: LatLng): Vec3 {
  const phi = lat * DEG_TO_RAD;
  const lam = lng * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lam), cosPhi * Math.sin(lam), Math.sin(phi)];
}

const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
const cross = (u: Vec3, v: Vec3): Vec3 => [
  u[1] * v[2] - u[2] * v[1],
  u[2] * v[0] - u[0] * v[2],
  u[0] * v[1] - u[1] * v[0],
];
const norm = (u: Vec3) => Math.hypot(u[0], u[1], u[2]);

/** Maximum Euclidean shift (metres) of a vertex after rounding to `precision` decimal degrees. */
function polylineRoundingMarginMetres(precision: number): number {
  return Math.SQRT2 * 0.5 * 10 ** -precision * DEG_TO_RAD * EARTH_RADIUS_M;
}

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
 * - `segments`: consecutive runs of points outside every privacy zone whose connecting edges never cross a zone, with
 *   degenerate 1-point runs dropped so a single isolated fix never leaks near a zone boundary. Gaps across zones are
 *   never bridged.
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

/**
 * Minimum great-circle distance in metres from `point` to the minor geodesic arc `[a, b]`.
 *
 * Uses 3D unit-sphere vector math so it remains accurate at high latitudes and across the ±180° antimeridian.
 */
export function distanceToSegmentMetres(point: LatLng, a: LatLng, b: LatLng): number {
  const va = toUnitVector(a);
  const vb = toUnitVector(b);
  const vc = toUnitVector(point);
  const n = cross(va, vb);
  const nLen = norm(n);
  if (nLen <= 1e-12) {
    return dot(va, vb) >= 0 ? haversineMetres(point[0], point[1], a[0], a[1]) : 0;
  }
  const ta = cross(n, va);
  const tb = cross(vb, n);
  if (dot(vc, ta) > 0 && dot(vc, tb) > 0) {
    const sinDist = Math.min(1, Math.abs(dot(vc, n)) / nLen);
    return EARTH_RADIUS_M * Math.asin(sinDist);
  }
  return Math.min(haversineMetres(point[0], point[1], a[0], a[1]), haversineMetres(point[0], point[1], b[0], b[1]));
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

/** True when the geodesic segment `[a, b]` passes within `zone.radiusM + marginM` of any privacy zone center. */
export function segmentIntersectsPrivacyZone(
  a: LatLng,
  b: LatLng,
  zones: readonly PrivacyZoneArea[],
  marginM = 0,
): boolean {
  for (const zone of zones) {
    if (!Number.isFinite(zone.radiusM) || zone.radiusM < 0) continue;
    if (distanceToSegmentMetres([zone.centerLat, zone.centerLng], a, b) <= zone.radiusM + marginM) return true;
  }
  return false;
}

/**
 * Redacts a GPS route against user-defined privacy zones (task 1.10).
 *
 * Excludes every point whose great-circle distance to any zone center is `<= zone.radiusM`, splits any edge between
 * consecutive retained points that passes through or within precision-rounding distance of a zone, drops degenerate
 * 1-point segments, encodes each surviving segment as a precision-5 polyline and derives `bounds` strictly from the
 * surviving segment points so map viewports and tile requests never touch redacted areas.
 */
export function redactRoute(
  points: readonly LatLng[],
  zones: readonly PrivacyZoneArea[],
  precision = POLYLINE_PRECISION,
): RedactedRoute {
  const segments: LatLng[][] = [];
  let current: LatLng[] = [];
  const edgeMarginM = polylineRoundingMarginMetres(precision);

  const flush = (): void => {
    if (current.length >= 2) segments.push(current);
    current = [];
  };

  for (const point of points) {
    if (isPointInPrivacyZone(point, zones)) {
      flush();
      continue;
    }
    const prev = current.at(-1);
    if (prev !== undefined && segmentIntersectsPrivacyZone(prev, point, zones, edgeMarginM)) {
      flush();
    }
    current.push(point);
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
