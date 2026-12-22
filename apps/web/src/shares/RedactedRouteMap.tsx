import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { tokens } from '@enduva/ui/tokens';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  acquireFirstPartyProtocol,
  buildFirstPartyMapRequest,
  buildRouteSegmentsGeoJson,
  decodeRouteSegments,
  isAbortError,
  type LngLat,
  MAP_REQUEST_TIMEOUT_MS,
  multiSegmentBounds,
  projectRouteSegmentsSvg,
} from '../activities/map';
import { m } from '../paraglide/messages.js';

const REDACTED_ROUTE_SOURCE = 'redacted-activity-route';

/**
 * Multi-segment MapLibre map for redacted routes (used by both the owner share preview and `/s/$token`).
 *
 * Accepts ONLY surviving redacted `segmentPolylines` — never unredacted routes or privacy zone coordinates.
 * Renders each segment as an independent GeoJSON `LineString` so no line ever bridges across a redacted zone,
 * derives the initial viewport strictly from surviving segment bounds so map tiles never touch privacy zones,
 * and initializes zero map/tile requests when `segmentPolylines` is empty.
 */
export function RedactedRouteMap({
  segmentPolylines,
  styleUrl,
  ariaLabel,
  compact = false,
  heightClass = 'h-72 sm:h-80',
  testId = 'redacted-route-map',
}: Readonly<{
  segmentPolylines: readonly string[];
  styleUrl: string;
  ariaLabel: string;
  compact?: boolean;
  heightClass?: string;
  testId?: string;
}>) {
  const segmentsKey = segmentPolylines.join('\n');
  const segments = useMemo(() => decodeRouteSegments(segmentsKey === '' ? [] : segmentsKey.split('\n')), [segmentsKey]);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapKey = `${styleUrl}\n${segmentsKey}`;
  const [statusState, setStatusState] = useState<{
    readonly key: string;
    readonly status: 'loading' | 'ready' | 'fallback';
  }>({ key: mapKey, status: 'loading' });
  const status = statusState.key === mapKey ? statusState.status : 'loading';

  useEffect(() => {
    if (segments.length === 0) return;
    const container = containerRef.current;
    if (container === null) return;

    const bounds = multiSegmentBounds(segments);
    if (bounds === null) return;

    let disposed = false;
    let mapInstance: import('maplibre-gl').Map | undefined;
    let releaseProtocol: (() => void) | undefined;
    let loadTimer: ReturnType<typeof setTimeout> | undefined;
    const allowedOrigin = new URL(styleUrl).origin;
    const geoJson = buildRouteSegmentsGeoJson(segments);

    const activateFallback = () => {
      if (disposed) return;
      if (loadTimer !== undefined) {
        clearTimeout(loadTimer);
        loadTimer = undefined;
      }
      setStatusState({ key: mapKey, status: 'fallback' });
      const current = mapInstance;
      mapInstance = undefined;
      current?.remove();
    };

    void (async () => {
      try {
        const maplibregl = await import('maplibre-gl');
        if (disposed) return;
        maplibregl.setWorkerUrl(maplibreWorkerUrl);
        releaseProtocol = acquireFirstPartyProtocol(maplibregl, allowedOrigin, MAP_REQUEST_TIMEOUT_MS);

        loadTimer = setTimeout(activateFallback, MAP_REQUEST_TIMEOUT_MS + 1_000);

        // Initial camera is derived strictly from the redacted segment bounds before any tile is requested.
        const map = new maplibregl.Map({
          container,
          interactive: !compact,
          keyboard: !compact,
          style: styleUrl,
          bounds,
          fitBoundsOptions: { padding: compact ? 10 : 40, maxZoom: 16 },
          attributionControl: { compact: true },
          transformRequest: (url) => buildFirstPartyMapRequest(url, allowedOrigin),
        });
        mapInstance = map;

        if (!compact) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

        map.on('load', () => {
          if (disposed || mapInstance !== map) return;
          if (loadTimer !== undefined) {
            clearTimeout(loadTimer);
            loadTimer = undefined;
          }
          map.addSource(REDACTED_ROUTE_SOURCE, {
            type: 'geojson',
            data: geoJson,
          });
          map.addLayer({
            id: 'redacted-route-casing',
            type: 'line',
            source: REDACTED_ROUTE_SOURCE,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': tokens.colors.light.surface, 'line-width': 7, 'line-opacity': 0.9 },
          });
          map.addLayer({
            id: 'redacted-route-line',
            type: 'line',
            source: REDACTED_ROUTE_SOURCE,
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': compact ? '#ce501b' : tokens.colors.light.primary, 'line-width': 4 },
          });
          map.fitBounds(bounds, { padding: compact ? 10 : 40, maxZoom: 16, animate: false });
          setStatusState({ key: mapKey, status: 'ready' });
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
  }, [compact, mapKey, segments, styleUrl]);

  if (segments.length === 0) return null;

  return (
    <div
      className={compact ? 'size-full' : 'flex flex-col gap-2'}
      data-testid={testId}
      data-segment-count={segments.length}
    >
      <div
        className={`relative ${heightClass} w-full overflow-hidden rounded-md border border-border bg-surface-muted`}
      >
        <div
          ref={containerRef}
          role="region"
          aria-label={ariaLabel}
          data-map-status={status}
          data-segment-count={segments.length}
          className={`size-full ${status === 'fallback' ? 'hidden' : ''}`}
        />
        {status === 'fallback' && <SvgSegmentsFallback segments={segments} ariaLabel={ariaLabel} />}
      </div>
      {!compact && status === 'fallback' && <p className="text-small text-muted">{m.activity_map_fallback()}</p>}
    </div>
  );
}

function SvgSegmentsFallback({
  segments,
  ariaLabel,
}: Readonly<{ segments: readonly (readonly LngLat[])[]; ariaLabel: string }>) {
  const projected = useMemo(() => projectRouteSegmentsSvg(segments, 600, 320, 28), [segments]);
  if (projected === null) return null;
  return (
    <svg viewBox="0 0 600 320" role="img" aria-label={ariaLabel} className="size-full">
      {projected.paths.map((d, index) => (
        <path
          key={index}
          d={d}
          fill="none"
          stroke="var(--enduva-color-primary)"
          strokeWidth="4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
