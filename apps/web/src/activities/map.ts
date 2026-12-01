import { decodePolyline } from '@enduva/domain';

/** GeoJSON coordinate order: `[longitude, latitude]`. */
export type LngLat = readonly [lng: number, lat: number];

/** Decodes a precision-5 encoded polyline into GeoJSON `[lng, lat]` positions. Invalid input returns `[]`. */
export function decodeRoute(encoded: string | null | undefined): LngLat[] {
  if (encoded === null || encoded === undefined || encoded.length === 0) return [];
  try {
    return decodePolyline(encoded).map(([lat, lng]) => [lng, lat] as const);
  } catch {
    return [];
  }
}

/** Bounding box `[[minLng, minLat], [maxLng, maxLat]]` for MapLibre `fitBounds`, or `null` when empty. */
export function routeBounds(coords: readonly LngLat[]): [[number, number], [number, number]] | null {
  const first = coords[0];
  if (first === undefined) return null;
  let minLng = first[0];
  let maxLng = first[0];
  let minLat = first[1];
  let maxLat = first[1];
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export interface FirstPartyMapRequest {
  readonly url: string;
  readonly referrerPolicy: 'no-referrer';
}

/**
 * Enforces the first-party tile proxy boundary (task 0.12f, #43) on every MapLibre request:
 * - Allows internal `blob:` / `data:` URLs (MapLibre workers and generated sprites).
 * - Refuses any HTTP(S) URL whose origin differs from `allowedOrigin` before `fetch` can run.
 * - Forces `referrerPolicy: 'no-referrer'` so no `Referer` header leaves.
 */
export function buildFirstPartyMapRequest(url: string, allowedOrigin: string): FirstPartyMapRequest {
  const parsed = new URL(url, allowedOrigin);
  if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') {
    return { url: parsed.href, referrerPolicy: 'no-referrer' };
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== allowedOrigin) {
    throw new TypeError(`Blocked non-first-party map request: ${parsed.origin}`);
  }
  return { url: parsed.href, referrerPolicy: 'no-referrer' };
}

export interface SvgRouteProjection {
  readonly path: string;
  readonly start: { readonly x: number; readonly y: number };
  readonly finish: { readonly x: number; readonly y: number };
}

/**
 * Equirectangular projection with `cos(midLat)` aspect correction for the SSR placeholder and no-WebGL fallback.
 * Returns `null` when fewer than two points exist.
 */
export function projectRouteSvg(
  coords: readonly LngLat[],
  width: number,
  height: number,
  padding = 24,
): SvgRouteProjection | null {
  if (coords.length < 2) return null;
  const bounds = routeBounds(coords);
  if (bounds === null) return null;
  const [[minLng, minLat], [maxLng, maxLat]] = bounds;
  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.1, Math.cos(midLatRad));
  const spanX = Math.max((maxLng - minLng) * cosLat, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  const innerW = Math.max(1, width - padding * 2);
  const innerH = Math.max(1, height - padding * 2);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const offsetX = padding + (innerW - spanX * scale) / 2;
  const offsetY = padding + (innerH - spanY * scale) / 2;

  const project = ([lng, lat]: LngLat) => ({
    x: Number((offsetX + (lng - minLng) * cosLat * scale).toFixed(1)),
    y: Number((offsetY + (maxLat - lat) * scale).toFixed(1)),
  });

  const projected = coords.map(project);
  const path = projected.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
  return { path, start: projected[0]!, finish: projected.at(-1)! };
}
