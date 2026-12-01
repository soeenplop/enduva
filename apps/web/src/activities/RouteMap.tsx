import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { tokens } from '@enduva/ui/tokens';
import { useEffect, useMemo, useRef, useState } from 'react';
import { m } from '../paraglide/messages.js';
import {
  buildFirstPartyMapRequest,
  decodeRoute,
  fetchFirstPartyMapResource,
  FIRST_PARTY_MAP_PROTOCOL,
  isAbortError,
  type LngLat,
  MAP_REQUEST_TIMEOUT_MS,
  projectRouteSvg,
  routeBounds,
} from './map';
import { box } from './ui';

const ROUTE_SOURCE = 'activity-route';
const ENDPOINTS_SOURCE = 'activity-endpoints';

// Ref-counted registry of active first-party tile proxy origins for the MapLibre custom protocol.
const activeOriginRefs = new Map<string, number>();
let protocolRegistered = false;

function acquireFirstPartyProtocol(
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

/**
 * Interactive MapLibre route map backed exclusively by the first-party tile proxy (`styleUrl`).
 * MapLibre is loaded dynamically inside `useEffect` so SSR never touches `window` or WebGL; when WebGL or the tile
 * proxy is unavailable, an accessible SVG outline of the decoded track is shown instead.
 */
export function RouteMap({
  routePolyline,
  styleUrl,
}: Readonly<{ routePolyline: string | null | undefined; styleUrl: string }>) {
  const coords = useMemo(() => decodeRoute(routePolyline), [routePolyline]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');

  useEffect(() => {
    if (coords.length < 2) return;
    const container = containerRef.current;
    if (container === null) return;

    let disposed = false;
    let mapInstance: import('maplibre-gl').Map | undefined;
    let releaseProtocol: (() => void) | undefined;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    const allowedOrigin = new URL(styleUrl).origin;
    const bounds = routeBounds(coords);
    const start = coords[0]!;
    const finish = coords.at(-1)!;

    const activateFallback = () => {
      if (disposed) return;
      if (loadTimer !== undefined) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      setStatus('fallback');
      const current = mapInstance;
      mapInstance = undefined;
      current?.remove();
    };

    void (async () => {
      try {
        const maplibregl = await import('maplibre-gl');
        if (disposed) return;
        // MapLibre v6 loads its worker from a separate file; point it at Vite's emitted asset URL.
        maplibregl.setWorkerUrl(maplibreWorkerUrl);
        releaseProtocol = acquireFirstPartyProtocol(maplibregl, allowedOrigin, MAP_REQUEST_TIMEOUT_MS);

        loadTimer = setTimeout(activateFallback, MAP_REQUEST_TIMEOUT_MS + 1_000);

        const map = new maplibregl.Map({
          container,
          style: styleUrl,
          ...(bounds !== null ? { bounds, fitBoundsOptions: { padding: 40, maxZoom: 16 } } : {}),
          attributionControl: { compact: true },
          transformRequest: (url) => buildFirstPartyMapRequest(url, allowedOrigin),
        });
        mapInstance = map;

        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

        map.on('load', () => {
          if (disposed || mapInstance !== map) return;
          if (loadTimer !== undefined) {
            clearTimeout(loadTimer);
            loadTimer = undefined;
          }
          map.addSource(ROUTE_SOURCE, {
            type: 'geojson',
            data: {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: coords as [number, number][] },
            },
          });
          map.addLayer({
            id: 'activity-route-casing',
            type: 'line',
            source: ROUTE_SOURCE,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': tokens.colors.light.surface, 'line-width': 7, 'line-opacity': 0.9 },
          });
          map.addLayer({
            id: 'activity-route-line',
            type: 'line',
            source: ROUTE_SOURCE,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': tokens.colors.light.primary, 'line-width': 4 },
          });
          map.addSource(ENDPOINTS_SOURCE, {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: [
                {
                  type: 'Feature',
                  properties: { kind: 'start' },
                  geometry: { type: 'Point', coordinates: [start[0], start[1]] },
                },
                {
                  type: 'Feature',
                  properties: { kind: 'finish' },
                  geometry: { type: 'Point', coordinates: [finish[0], finish[1]] },
                },
              ],
            },
          });
          map.addLayer({
            id: 'activity-endpoints-circles',
            type: 'circle',
            source: ENDPOINTS_SOURCE,
            paint: {
              'circle-radius': 6,
              'circle-color': [
                'match',
                ['get', 'kind'],
                'start',
                tokens.colors.light.primaryContainer,
                tokens.colors.light.accent,
              ],
              'circle-stroke-color': tokens.colors.light.surface,
              'circle-stroke-width': 2.5,
            },
          });
          if (bounds !== null) map.fitBounds(bounds, { padding: 40, maxZoom: 16, animate: false });
          setStatus('ready');
        });

        map.on('error', (event) => {
          if (disposed || mapInstance !== map || isAbortError(event.error)) return;
          activateFallback();
        });
      } catch {
        activateFallback();
      }
    })();

    return () => {
      disposed = true;
      if (loadTimer !== undefined) clearTimeout(loadTimer);
      mapInstance?.remove();
      mapInstance = undefined;
      releaseProtocol?.();
    };
  }, [coords, styleUrl]);

  return (
    <section aria-labelledby="activity-map-title" className={`${box} flex flex-col gap-3 p-4 lg:p-6`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="activity-map-title" className="text-lead">
          {m.activity_map_title()}
        </h2>
        {coords.length >= 2 && (
          <div className="flex items-center gap-4 text-caption font-semibold text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-pill bg-primary-container" />
              {m.activity_map_start()}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-pill bg-accent" />
              {m.activity_map_finish()}
            </span>
          </div>
        )}
      </div>

      {coords.length < 2 ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">
          {m.activity_map_empty()}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="relative h-72 w-full overflow-hidden rounded-md border border-border bg-surface-muted sm:h-80">
            <div
              ref={containerRef}
              role="region"
              aria-label={m.activity_map_aria()}
              data-map-status={status}
              className={`size-full ${status === 'fallback' ? 'hidden' : ''}`}
            />
            {status === 'fallback' && <SvgRouteFallback coords={coords} />}
          </div>
          {status === 'fallback' && <p className="text-small text-muted">{m.activity_map_fallback()}</p>}
        </div>
      )}
    </section>
  );
}

function SvgRouteFallback({ coords }: Readonly<{ coords: readonly LngLat[] }>) {
  const projected = useMemo(() => projectRouteSvg(coords, 600, 320, 28), [coords]);
  if (projected === null) return null;
  return (
    <svg viewBox="0 0 600 320" role="img" aria-label={m.activity_map_aria()} className="size-full">
      <path
        d={projected.path}
        fill="none"
        stroke="var(--enduva-color-primary)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={projected.start.x}
        cy={projected.start.y}
        r="6"
        fill="var(--enduva-color-primary-container)"
        stroke="var(--enduva-color-surface)"
        strokeWidth="2.5"
      />
      <circle
        cx={projected.finish.x}
        cy={projected.finish.y}
        r="6"
        fill="var(--enduva-color-accent)"
        stroke="var(--enduva-color-surface)"
        strokeWidth="2.5"
      />
    </svg>
  );
}
