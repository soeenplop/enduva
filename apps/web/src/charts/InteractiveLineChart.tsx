import { m } from '../paraglide/messages.js';
import { type KeyboardEvent, type PointerEvent, useMemo, useState } from 'react';
import { ChartTooltip, type ChartTooltipEntry, type SwatchKind } from './ChartTooltip';
import { nearestXIndex, pointerClientToSvgX, useChartWidth } from './useChartSize';

export interface ChartMargins {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface LineDataPoint {
  readonly x: number;
  readonly y: number;
  /** Draws a hollow marker (`surface` fill with series stroke), e.g. for estimated VO2max values. */
  readonly hollow?: boolean;
  readonly formattedValue?: string;
  readonly swatchOverride?: SwatchKind;
}

export interface LineSeries {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly points: readonly LineDataPoint[];
  /** Non-colour-only encoding: dash pattern on the SVG path (e.g. `'6 3'` or `'2 3'`). */
  readonly strokeDasharray?: string;
  readonly strokeWidth?: number;
  readonly strokeOpacity?: number;
  readonly areaFill?: string;
  /** Renders `<circle>` markers at every sample at rest. */
  readonly showPoints?: boolean;
  /** Set `false` for scatter-only series (e.g. daily weight dots behind a smoothed trend line). */
  readonly showLine?: boolean;
  readonly pointRadius?: number;
  readonly pointOpacity?: number;
  readonly swatch?: SwatchKind;
  readonly formatValue?: (y: number, point: LineDataPoint) => string;
}

export interface ChartAxisTick {
  readonly value: number;
  readonly label: string;
  readonly anchor?: 'start' | 'middle' | 'end';
}

export interface InteractiveLineChartProps {
  readonly ariaLabel: string;
  readonly series: readonly LineSeries[];
  readonly xDomain: readonly [number, number];
  readonly yDomain: readonly [number, number];
  readonly yTicks: readonly number[];
  readonly xTicks: readonly ChartAxisTick[];
  readonly formatYTick: (value: number) => string;
  readonly formatTooltipHeading: (xValue: number) => string;
  readonly height?: number;
  readonly defaultWidth?: number;
  readonly margins?: ChartMargins;
  readonly svgClassName?: string;
  readonly invertY?: boolean;
  /** Draws the `y = 0` tick line solid instead of dashed (e.g. TSB form balance). */
  readonly emphasizeZero?: boolean;
  readonly forecastFrom?: number;
  readonly bands?: readonly { low: number; high: number; color: string }[];
  /** Controlled active X coordinate for linked crosshairs across multiple charts. */
  readonly activeX?: number | null;
  readonly onActiveXChange?: (nextX: number | null) => void;
  /** Enables horizontal drag-to-zoom brush selection across the X axis. */
  readonly enableZoom?: boolean;
  readonly onZoomSelect?: (startX: number, endX: number) => void;
  readonly onZoomReset?: () => void;
}

const DEFAULT_MARGINS: ChartMargins = { left: 48, right: 14, top: 12, bottom: 26 };
const MIN_BRUSH_PX = 10;

export interface ProjectedLineSeries {
  readonly series: LineSeries;
  readonly plotted: readonly { readonly px: number; readonly py: number; readonly point: LineDataPoint }[];
  readonly linePath: string;
  readonly areaPath: string | null;
}

/** Pure projection helper so unit tests can inspect exact SVG coordinates at any responsive width. */
export function projectLineChart(
  seriesList: readonly LineSeries[],
  xDomain: readonly [number, number],
  yDomain: readonly [number, number],
  width: number,
  height: number,
  margins: ChartMargins = DEFAULT_MARGINS,
  invertY = false,
) {
  const plotW = Math.max(1, width - margins.left - margins.right);
  const plotH = Math.max(1, height - margins.top - margins.bottom);
  const [xMin, xMax] = xDomain;
  const [yMin, yMax] = yDomain;
  const xSpan = xMax - xMin;
  const ySpan = Math.max(1e-9, yMax - yMin);
  const baselineY = margins.top + plotH;

  const xToPx = (x: number) =>
    Number((margins.left + (xSpan === 0 ? plotW / 2 : ((x - xMin) / xSpan) * plotW)).toFixed(1));
  const pxToX = (px: number) => {
    if (xSpan === 0) return xMin;
    const clampedRatio = Math.max(0, Math.min(1, (px - margins.left) / plotW));
    return xMin + clampedRatio * xSpan;
  };
  const yToPx = (y: number) => {
    const ratio = (y - yMin) / ySpan;
    const norm = invertY ? ratio : 1 - ratio;
    return Number((margins.top + norm * plotH).toFixed(1));
  };

  const projected: ProjectedLineSeries[] = seriesList.map((series) => {
    const plotted = series.points.map((point) => ({
      px: xToPx(point.x),
      py: yToPx(point.y),
      point,
    }));
    const showLine = series.showLine ?? true;
    const linePath =
      showLine && plotted.length > 0 ? plotted.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.px} ${p.py}`).join(' ') : '';
    const areaPath =
      series.areaFill !== undefined && linePath !== '' && plotted.length >= 2
        ? `${linePath} L${plotted.at(-1)!.px} ${baselineY} L${plotted[0]!.px} ${baselineY} Z`
        : null;
    return { series, plotted, linePath, areaPath };
  });

  // Distinct sorted X positions across all series for keyboard & pointer scrubbing.
  const uniqueXMap = new Map<number, number>();
  for (const item of projected) {
    for (const p of item.plotted) {
      if (!uniqueXMap.has(p.point.x)) uniqueXMap.set(p.point.x, p.px);
    }
  }
  const scrubStops = [...uniqueXMap.entries()].map(([dataX, x]) => ({ dataX, x })).sort((a, b) => a.dataX - b.dataX);

  return { plotW, plotH, baselineY, xToPx, pxToX, yToPx, projected, scrubStops };
}

/**
 * Responsive, accessible SVG line/area/scatter chart with pointer hover, touch scrubbing, keyboard navigation,
 * linked crosshair support, and optional drag-to-zoom brushing.
 */
export function InteractiveLineChart({
  ariaLabel,
  series,
  xDomain,
  yDomain,
  yTicks,
  xTicks,
  formatYTick,
  formatTooltipHeading,
  height = 180,
  defaultWidth = 640,
  margins = DEFAULT_MARGINS,
  svgClassName = 'w-full',
  invertY = false,
  emphasizeZero = false,
  forecastFrom,
  bands,
  activeX: controlledActiveX,
  onActiveXChange,
  enableZoom = false,
  onZoomSelect,
  onZoomReset,
}: Readonly<InteractiveLineChartProps>) {
  const [focused, setFocused] = useState(false);
  const { containerRef, width } = useChartWidth(defaultWidth);
  const [uncontrolledActiveX, setUncontrolledActiveX] = useState<number | null>(null);
  const [brush, setBrush] = useState<{ readonly startPx: number; readonly currentPx: number } | null>(null);

  const isControlled = controlledActiveX !== undefined;
  const activeX = isControlled ? controlledActiveX : uncontrolledActiveX;
  const setActiveX = (next: number | null) => {
    if (!isControlled) setUncontrolledActiveX(next);
    onActiveXChange?.(next);
  };

  const layout = useMemo(
    () => projectLineChart(series, xDomain, yDomain, width, height, margins, invertY),
    [series, xDomain, yDomain, width, height, margins, invertY],
  );

  // Hide interior X ticks on very narrow mobile containers (< 340 px) so start and end labels never collide.
  const visibleXTicks = useMemo(
    () => (width < 340 && xTicks.length > 2 ? [xTicks[0]!, xTicks.at(-1)!] : xTicks),
    [width, xTicks],
  );

  // Resolve active points at `activeX` (exact match when shared X axis, or nearest sample within each series).
  const activeDetails = useMemo(() => {
    if (activeX === null || layout.scrubStops.length === 0) return null;
    const cursorPx = layout.xToPx(activeX);
    const entries: ChartTooltipEntry[] = [];
    let sampleX = activeX;
    const markers: {
      readonly key: string;
      readonly px: number;
      readonly py: number;
      readonly color: string;
      readonly hollow: boolean;
    }[] = [];

    // Estimate the spacing tolerance so sparse series only show values near the cursor.
    const domainSpan = Math.abs(xDomain[1] - xDomain[0]);
    const maxSnapDist = domainSpan > 0 ? domainSpan * 0.25 : Number.POSITIVE_INFINITY;

    for (const item of layout.projected) {
      if (item.plotted.length === 0) continue;
      const idx = nearestXIndex(item.series.points, activeX);
      if (idx < 0) continue;
      const hit = item.plotted[idx]!;
      if (layout.projected.length > 1 && Math.abs(hit.point.x - activeX) > maxSnapDist) continue;
      if (layout.projected.length === 1) sampleX = hit.point.x;
      const formatted =
        hit.point.formattedValue ??
        (item.series.formatValue ? item.series.formatValue(hit.point.y, hit.point) : String(hit.point.y));
      const defaultSwatch: SwatchKind =
        hit.point.swatchOverride ??
        item.series.swatch ??
        (item.series.strokeDasharray === '2 3'
          ? 'dotted'
          : item.series.strokeDasharray !== undefined
            ? 'dashed'
            : hit.point.hollow
              ? 'hollow-dot'
              : item.series.showLine === false
                ? 'filled-dot'
                : 'solid');
      entries.push({
        key: item.series.id,
        label: item.series.label,
        value: formatted,
        color: item.series.color,
        swatch: defaultSwatch,
      });
      markers.push({
        key: item.series.id,
        px: hit.px,
        py: hit.py,
        color: item.series.color,
        hollow: Boolean(hit.point.hollow),
      });
    }
    if (entries.length === 0) return null;
    const heading = formatTooltipHeading(sampleX);
    const xRatio = width > 0 ? cursorPx / width : 0.5;
    const liveSummary = `${heading}: ${entries.map((e) => `${e.label} ${e.value}`).join(', ')}`;
    return { cursorPx, xRatio, heading, entries, markers, liveSummary };
  }, [activeX, layout, xDomain, formatTooltipHeading, width]);

  function resolvePointerX(event: PointerEvent<SVGSVGElement>): number | null {
    return pointerClientToSvgX(event.clientX, event.clientY, event.currentTarget, width, height);
  }

  function updateScrubFromSvgX(svgX: number) {
    if (layout.scrubStops.length === 0) return;
    const idx = nearestXIndex(layout.scrubStops, svgX);
    if (idx >= 0) setActiveX(layout.scrubStops[idx]!.dataX);
  }

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const svgX = resolvePointerX(event);
    if (svgX === null) return;
    updateScrubFromSvgX(svgX);
    if (enableZoom && onZoomSelect !== undefined) {
      const clampedPx = Math.max(margins.left, Math.min(width - margins.right, svgX));
      setBrush({ startPx: clampedPx, currentPx: clampedPx });
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic events in tests may not have an active pointerId.
        }
      }
    }
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const svgX = resolvePointerX(event);
    if (svgX === null) return;
    updateScrubFromSvgX(svgX);
    if (brush !== null) {
      const clampedPx = Math.max(margins.left, Math.min(width - margins.right, svgX));
      setBrush({ startPx: brush.startPx, currentPx: clampedPx });
    }
  }

  function onPointerUp(event: PointerEvent<SVGSVGElement>) {
    if (brush !== null) {
      const loPx = Math.min(brush.startPx, brush.currentPx);
      const hiPx = Math.max(brush.startPx, brush.currentPx);
      setBrush(null);
      if (typeof event.currentTarget.releasePointerCapture === 'function') {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore if not captured.
        }
      }
      if (hiPx - loPx >= MIN_BRUSH_PX && onZoomSelect !== undefined) {
        onZoomSelect(layout.pxToX(loPx), layout.pxToX(hiPx));
      }
    }
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const stops = layout.scrubStops;
    if (stops.length === 0) return;
    const currentIdx =
      activeX === null
        ? -1
        : nearestXIndex(
            stops.map((s) => ({ x: s.dataX })),
            activeX,
          );
    const step = event.shiftKey ? 10 : 1;

    switch (event.key) {
      case 'ArrowRight': {
        event.preventDefault();
        const nextIdx = currentIdx < 0 ? 0 : Math.min(stops.length - 1, currentIdx + step);
        setActiveX(stops[nextIdx]!.dataX);
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        const nextIdx = currentIdx < 0 ? stops.length - 1 : Math.max(0, currentIdx - step);
        setActiveX(stops[nextIdx]!.dataX);
        break;
      }
      case 'Home': {
        event.preventDefault();
        setActiveX(stops[0]!.dataX);
        break;
      }
      case 'End': {
        event.preventDefault();
        setActiveX(stops.at(-1)!.dataX);
        break;
      }
      case 'Escape': {
        if (activeX !== null) {
          event.preventDefault();
          setActiveX(null);
        } else if (onZoomReset !== undefined) {
          event.preventDefault();
          onZoomReset();
        }
        break;
      }
    }
  }

  const brushRect =
    brush !== null && Math.abs(brush.currentPx - brush.startPx) >= MIN_BRUSH_PX
      ? {
          x: Math.min(brush.startPx, brush.currentPx),
          width: Math.abs(brush.currentPx - brush.startPx),
        }
      : null;

  return (
    <div ref={containerRef} className="relative w-full min-w-0 max-w-full">
      {activeDetails !== null && brushRect === null && (
        <ChartTooltip heading={activeDetails.heading} entries={activeDetails.entries} xRatio={activeDetails.xRatio} />
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        aria-description={m.chart_scrub_aria({ title: ariaLabel })}
        tabIndex={0}
        className={`${svgClassName} block max-w-full touch-pan-y select-none rounded-sm`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setBrush(null)}
        onPointerLeave={() => {
          if (brush === null) setActiveX(null);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActiveX(null);
        }}
        onKeyDown={onKeyDown}
      >
        {bands?.map((band) => (
          <rect
            aria-hidden="true"
            key={band.low}
            x={margins.left}
            width={layout.plotW}
            y={Math.min(layout.yToPx(band.high), layout.yToPx(band.low))}
            height={Math.abs(layout.yToPx(band.low) - layout.yToPx(band.high))}
            fill={band.color}
            opacity={0.1}
          />
        ))}
        {forecastFrom !== undefined && (
          <line
            aria-hidden="true"
            x1={layout.xToPx(forecastFrom)}
            x2={layout.xToPx(forecastFrom)}
            y1={margins.top}
            y2={layout.baselineY}
            stroke="currentColor"
            opacity={0.5}
          />
        )}
        {yTicks.map((tickValue) => {
          const y = layout.yToPx(tickValue);
          const isZero = emphasizeZero && tickValue === 0;
          return (
            <g key={tickValue}>
              <line
                x1={margins.left}
                x2={width - margins.right}
                y1={y}
                y2={y}
                stroke="var(--enduva-color-border)"
                strokeDasharray={isZero ? undefined : '3 3'}
                strokeWidth="1"
              />
              <text x={margins.left - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--enduva-color-muted)">
                {formatYTick(tickValue)}
              </text>
            </g>
          );
        })}

        {layout.projected.map(({ series: s, plotted, linePath, areaPath }) => (
          <g key={s.id} data-series={s.id}>
            {areaPath !== null && <path d={areaPath} fill={s.areaFill} />}
            {linePath !== '' && (
              <path
                d={
                  forecastFrom === undefined
                    ? linePath
                    : plotted
                        .filter((p) => p.point.x <= forecastFrom)
                        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.px} ${p.py}`)
                        .join(' ')
                }
                fill="none"
                stroke={s.color}
                strokeWidth={s.strokeWidth ?? 2}
                strokeOpacity={s.strokeOpacity}
                strokeDasharray={s.strokeDasharray}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            )}
            {forecastFrom !== undefined && (
              <polyline
                points={plotted
                  .filter((p) => p.point.x >= forecastFrom)
                  .map((p) => `${p.px},${p.py}`)
                  .join(' ')}
                fill="none"
                stroke={s.color}
                strokeWidth={s.strokeWidth ?? 2}
                strokeDasharray="5 4"
                opacity={0.7}
              />
            )}
            {s.showPoints &&
              plotted.map((p) => (
                <circle
                  key={`${s.id}-${p.point.x}`}
                  cx={p.px}
                  cy={p.py}
                  r={s.pointRadius ?? 3.5}
                  fill={p.point.hollow ? 'var(--enduva-color-surface)' : s.color}
                  stroke={p.point.hollow ? s.color : undefined}
                  strokeWidth={p.point.hollow ? 1.5 : undefined}
                  opacity={s.pointOpacity}
                />
              ))}
          </g>
        ))}

        {brushRect !== null && (
          <rect
            data-chart-brush=""
            x={brushRect.x}
            y={margins.top}
            width={brushRect.width}
            height={layout.plotH}
            fill="color-mix(in srgb, var(--enduva-color-primary) 16%, transparent)"
            stroke="var(--enduva-color-primary)"
            strokeWidth="1"
          />
        )}

        {activeDetails !== null && (
          <g aria-hidden="true" data-chart-crosshair="">
            <line
              x1={activeDetails.cursorPx}
              x2={activeDetails.cursorPx}
              y1={margins.top}
              y2={height - margins.bottom}
              stroke="var(--enduva-color-outline)"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            {activeDetails.markers.map((marker) => (
              <circle
                key={marker.key}
                cx={marker.px}
                cy={marker.py}
                r="4.5"
                fill={marker.hollow ? 'var(--enduva-color-surface)' : marker.color}
                stroke={marker.hollow ? marker.color : 'var(--enduva-color-surface)'}
                strokeWidth="2"
              />
            ))}
          </g>
        )}

        {visibleXTicks.map((tick, index) => {
          const x = layout.xToPx(tick.value);
          const anchor = tick.anchor ?? (index === 0 ? 'start' : index === visibleXTicks.length - 1 ? 'end' : 'middle');
          return (
            <text
              key={`${tick.value}-${index}`}
              x={x}
              y={height - 6}
              textAnchor={anchor}
              fontSize="11"
              fill="var(--enduva-color-muted)"
            >
              {tick.label}
            </text>
          );
        })}
      </svg>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {focused ? activeDetails?.liveSummary : ''}
      </span>
    </div>
  );
}
