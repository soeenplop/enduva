import { decodePolyline } from '@enduva/domain';
import type { AddProtocolResponseData, GetResourceResponse, RequestParameters } from 'maplibre-gl';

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

/** Decodes multiple precision-5 encoded segment polylines, dropping empty or single-point segments. */
export function decodeRouteSegments(encoded: readonly string[] | null | undefined): LngLat[][] {
  if (encoded === null || encoded === undefined || encoded.length === 0) return [];
  const segments: LngLat[][] = [];
  for (const polyline of encoded) {
    const coords = decodeRoute(polyline);
    if (coords.length >= 2) segments.push(coords);
  }
  return segments;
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

/** Bounding box derived strictly from surviving redacted route segments, or `null` when empty. */
export function multiSegmentBounds(
  segments: readonly (readonly LngLat[])[],
): [[number, number], [number, number]] | null {
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let count = 0;
  for (const segment of segments) {
    if (segment.length < 2) continue;
    for (const [lng, lat] of segment) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      count += 1;
    }
  }
  if (count === 0) return null;
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

export interface RouteSegmentsGeoJson {
  readonly type: 'FeatureCollection';
  readonly features: {
    readonly type: 'Feature';
    readonly properties: { readonly segmentIndex: number };
    readonly geometry: {
      readonly type: 'LineString';
      readonly coordinates: [number, number][];
    };
  }[];
}

/**
 * Builds a GeoJSON FeatureCollection of disjoint `LineString` features, one per surviving segment, so MapLibre never
 * draws a connecting line across a redacted privacy zone.
 */
export function buildRouteSegmentsGeoJson(segments: readonly (readonly LngLat[])[]): RouteSegmentsGeoJson {
  const features: RouteSegmentsGeoJson['features'] = [];
  for (const segment of segments) {
    if (segment.length < 2) continue;
    features.push({
      type: 'Feature',
      properties: { segmentIndex: features.length },
      geometry: {
        type: 'LineString',
        coordinates: segment.map(([lng, lat]) => [lng, lat]),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

export const FIRST_PARTY_MAP_PROTOCOL = 'enduva-tile';
export const FIRST_PARTY_MAP_PREFIX = `${FIRST_PARTY_MAP_PROTOCOL}://`;
export const MAP_REQUEST_TIMEOUT_MS = 6_000;

export interface FirstPartyMapRequest {
  readonly url: string;
  readonly referrerPolicy: 'no-referrer';
}

/**
 * Enforces the first-party tile proxy boundary (task 0.12f, #43) on every MapLibre request:
 * - Allows internal `blob:` / `data:` URLs (MapLibre workers and generated sprites).
 * - Refuses any HTTP(S) URL whose origin differs from `allowedOrigin` before `fetch` can run.
 * - Routes every accepted HTTP(S) URL through the custom `enduva-tile://` protocol so main-thread
 *   and worker fetches both run with `redirect: 'error'`, `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`.
 */
export function buildFirstPartyMapRequest(url: string, allowedOrigin: string): FirstPartyMapRequest {
  const raw = url.startsWith(FIRST_PARTY_MAP_PREFIX) ? url.slice(FIRST_PARTY_MAP_PREFIX.length) : url;
  const parsed = new URL(raw, allowedOrigin);
  if (parsed.protocol === 'blob:' || parsed.protocol === 'data:') {
    return { url: parsed.href, referrerPolicy: 'no-referrer' };
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin !== allowedOrigin) {
    throw new TypeError(`Blocked non-first-party map request: ${parsed.origin}`);
  }
  return { url: `${FIRST_PARTY_MAP_PREFIX}${parsed.href}`, referrerPolicy: 'no-referrer' };
}

/** Returns true when `error` is a caller-driven abort (e.g. MapLibre cancelling a tile on pan/zoom). */
export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/**
 * Executes a first-party map resource fetch for the `enduva-tile://` MapLibre protocol:
 * - Re-checks that the unwrapped URL matches `allowedOrigins`.
 * - Disables HTTP redirects (`redirect: 'error'`) so a 3xx `Location` header can never cause a
 *   browser request to a third-party origin.
 * - Suppresses cookies (`credentials: 'omit'`) and `Referer` (`referrerPolicy: 'no-referrer'`).
 * - Applies a bounded request timeout distinct from caller aborts so hung proxies fall back cleanly.
 */
export async function fetchFirstPartyMapResource(
  params: RequestParameters,
  abortController: AbortController,
  allowedOrigins: ReadonlySet<string>,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = MAP_REQUEST_TIMEOUT_MS,
): Promise<GetResourceResponse<AddProtocolResponseData>> {
  if (!params.url.startsWith(FIRST_PARTY_MAP_PREFIX)) {
    throw new TypeError(`Unexpected map protocol URL: ${params.url}`);
  }
  const parsed = new URL(params.url.slice(FIRST_PARTY_MAP_PREFIX.length));
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !allowedOrigins.has(parsed.origin)) {
    throw new TypeError(`Blocked non-first-party map request: ${parsed.origin}`);
  }

  const requestController = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => requestController.abort(abortController.signal.reason);
  if (abortController.signal.aborted) {
    onCallerAbort();
  } else {
    abortController.signal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    requestController.abort();
  }, timeoutMs);

  try {
    const headers = new Headers(params.headers as HeadersInit | undefined);
    if (params.type === 'json' && !headers.has('Accept')) headers.set('Accept', 'application/json');

    const response = await fetchImpl(parsed.href, {
      method: params.method ?? 'GET',
      headers,
      ...(params.cache !== undefined ? { cache: params.cache } : {}),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: requestController.signal,
    });

    if (response.redirected || (response.url.length > 0 && new URL(response.url).origin !== parsed.origin)) {
      throw new TypeError(`Blocked redirected map request from ${parsed.origin}`);
    }

    const cacheControl = response.headers.get('cache-control');
    const expires = response.headers.get('expires');
    const meta = {
      ...(cacheControl !== null ? { cacheControl } : {}),
      ...(expires !== null ? { expires } : {}),
    };

    if (response.status === 204) {
      const empty: AddProtocolResponseData =
        params.type === 'string' ? '' : params.type === 'json' ? {} : new ArrayBuffer(0);
      return { data: empty, ...meta };
    }
    if (!response.ok) {
      throw new Error(`First-party map request failed (${response.status})`);
    }
    if (params.type === 'json') {
      const data = (await response.json()) as object;
      return { data, ...meta };
    }
    if (params.type === 'string') {
      return { data: await response.text(), ...meta };
    }
    return { data: await response.arrayBuffer(), ...meta };
  } catch (error) {
    if (timedOut) throw new Error(`First-party map request timed out after ${timeoutMs} ms`);
    throw error;
  } finally {
    clearTimeout(timer);
    abortController.signal.removeEventListener('abort', onCallerAbort);
  }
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

export interface SvgMultiSegmentProjection {
  readonly paths: readonly string[];
}

/**
 * Equirectangular projection for multi-segment redacted routes (SVG fallback when WebGL or the tile proxy is
 * unavailable). Projects strictly from surviving segments and emits one disjoint SVG path per segment.
 */
export function projectRouteSegmentsSvg(
  segments: readonly (readonly LngLat[])[],
  width: number,
  height: number,
  padding = 24,
): SvgMultiSegmentProjection | null {
  const valid = segments.filter((segment) => segment.length >= 2);
  const bounds = multiSegmentBounds(valid);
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

  const paths = valid.map((segment) =>
    segment
      .map(project)
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`)
      .join(' '),
  );
  return { paths };
}

// Ref-counted registry of active first-party tile proxy origins shared across concurrent MapLibre instances
// (e.g. activity detail map + share preview map mounted on the same page).
const activeOriginRefs = new Map<string, number>();
let protocolRegistered = false;

export function acquireFirstPartyProtocol(
  maplibregl: typeof import('maplibre-gl'),
  allowedOrigin: string,
  timeoutMs: number,
): () => void {
  activeOriginRefs.set(allowedOrigin, (activeOriginRefs.get(allowedOrigin) ?? 0) + 1);
  if (!protocolRegistered) {
    maplibregl.addProtocol(FIRST_PARTY_MAP_PROTOCOL, (params, abortController) =>
      fetchFirstPartyMapResource(params, abortController, new Set(activeOriginRefs.keys()), fetch, timeoutMs),
    );
    protocolRegistered = true;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (activeOriginRefs.get(allowedOrigin) ?? 1) - 1;
    if (next <= 0) activeOriginRefs.delete(allowedOrigin);
    else activeOriginRefs.set(allowedOrigin, next);
    if (activeOriginRefs.size === 0 && protocolRegistered) {
      maplibregl.removeProtocol(FIRST_PARTY_MAP_PROTOCOL);
      protocolRegistered = false;
    }
  };
}
