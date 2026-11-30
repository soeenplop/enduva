import type { ActivityStream } from './stream.js';

/** A WGS84 position in degrees. */
export type LatLng = readonly [lat: number, lng: number];

/**
 * Google's encoded polyline uses 5 decimals (about 1 m), which is enough for route previews
 * (`activity_streams.route_polyline`). Precision 6 (about 0.1 m) is the other common variant.
 */
export const POLYLINE_PRECISION = 5;

/** Positions of the stream where both latitude and longitude are present. */
export function routePoints(stream: ActivityStream): LatLng[] {
  const { lat, lng } = stream;
  if (!lat || !lng) return [];
  const out: LatLng[] = [];
  lat.forEach((la, i) => {
    const ln = lng[i] ?? null;
    if (la !== null && ln !== null) out.push([la, ln]);
  });
  return out;
}

function encodeValue(delta: number): string {
  // Zig-zag the sign into the lowest bit, then emit 5-bit chunks, lowest first, with 0x20 marking "more follows".
  let value = delta < 0 ? ~(delta << 1) : delta << 1;
  let out = '';
  while (value >= 0x20) {
    out += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
    value >>>= 5;
  }
  return out + String.fromCharCode(value + 63);
}

/**
 * Encodes positions in Google's encoded polyline format. Coordinates are rounded to `precision` decimals first and
 * the deltas are taken between rounded integers, so rounding errors don't accumulate along the route.
 */
export function encodePolyline(points: readonly LatLng[], precision = POLYLINE_PRECISION): string {
  const factor = 10 ** precision;
  let prevLat = 0;
  let prevLng = 0;
  let out = '';
  for (const [lat, lng] of points) {
    const la = Math.round(lat * factor);
    const ln = Math.round(lng * factor);
    out += encodeValue(la - prevLat) + encodeValue(ln - prevLng);
    prevLat = la;
    prevLng = ln;
  }
  return out;
}

/** Decodes a Google encoded polyline. Throws on a truncated string. */
export function decodePolyline(encoded: string, precision = POLYLINE_PRECISION): LatLng[] {
  const factor = 10 ** precision;
  const out: LatLng[] = [];
  let index = 0;
  const next = (): number => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new RangeError('truncated polyline');
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >>> 1) : result >>> 1;
  };
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    lat += next();
    lng += next();
    out.push([lat / factor, lng / factor]);
  }
  return out;
}
