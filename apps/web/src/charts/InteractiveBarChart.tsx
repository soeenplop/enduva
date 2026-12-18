import { m } from '../paraglide/messages.js';
import { type KeyboardEvent, type PointerEvent, useMemo, useState } from 'react';
import { ChartTooltip } from './ChartTooltip';
import type { ChartMargins } from './InteractiveLineChart';
import { nearestXIndex, pointerClientToSvgX, useChartWidth } from './useChartSize';

export interface BarDatum {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly formattedValue?: string;
}

export interface BarXTick {
  readonly xRatio: number;
  readonly label: string;
  readonly anchor?: 'start' | 'middle' | 'end';
}

export interface InteractiveBarChartProps {
  readonly ariaLabel: string;
  readonly seriesLabel: string;
  readonly bars: readonly BarDatum[];
  readonly maxValue: number;
  readonly yTicks: readonly number[];
  readonly xTicks: readonly BarXTick[];
  readonly formatYTick: (value: number) => string;
  readonly formatTooltipValue?: (value: number, bar: BarDatum) => string;
  readonly color?: string;
  readonly height?: number;
  readonly defaultWidth?: number;
  readonly margins?: ChartMargins;
  readonly svgClassName?: string;
  readonly showBaseline?: boolean;
}

const DEFAULT_MARGINS: ChartMargins = { left: 48, right: 14, top: 10, bottom: 24 };

/**
 * Responsive, accessible SVG bar chart with pointer hover, touch scrubbing, keyboard navigation, and tooltip.
 * Renders only data `<rect>` elements at rest.
 */
export function InteractiveBarChart({
  ariaLabel,
  seriesLabel,
  bars,
  maxValue,
  yTicks,
  xTicks,
  formatYTick,
  formatTooltipValue,
  color = 'var(--enduva-color-primary)',
  height = 140,
  defaultWidth = 640,
  margins = DEFAULT_MARGINS,
  svgClassName = 'w-full',
  showBaseline = false,
}: Readonly<InteractiveBarChartProps>) {
  const [focused, setFocused] = useState(false);
  const { containerRef, width } = useChartWidth(defaultWidth);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const safeMax = Math.max(1e-6, maxValue);
  const plotW = Math.max(1, width - margins.left - margins.right);
  const plotH = Math.max(1, height - margins.top - margins.bottom);
  const baselineY = margins.top + plotH;

  const plottedBars = useMemo(() => {
    if (bars.length === 0) return [];
    const slot = plotW / bars.length;
    const barW = Math.min(32, slot * 0.7);
    return bars.map((bar, index) => {
      const x = Number((margins.left + index * slot + (slot - barW) / 2).toFixed(1));
      const h = Number((Math.max(0, Math.min(1, bar.value / safeMax)) * plotH).toFixed(1));
      return {
        bar,
        x,
        y: Number((baselineY - h).toFixed(1)),
        width: barW,
        height: h,
        centerX: Number((x + barW / 2).toFixed(1)),
      };
    });
  }, [bars, margins.left, plotW, plotH, baselineY, safeMax]);

  const visibleXTicks = useMemo(
    () => (width < 340 && xTicks.length > 2 ? [xTicks[0]!, xTicks.at(-1)!] : xTicks),
    [width, xTicks],
  );

  const activeBar = activeIndex !== null ? plottedBars[activeIndex] : undefined;
  const activeValueText =
    activeBar !== undefined
      ? (activeBar.bar.formattedValue ??
        (formatTooltipValue ? formatTooltipValue(activeBar.bar.value, activeBar.bar) : String(activeBar.bar.value)))
      : '';

  function updateFromPointer(event: PointerEvent<SVGSVGElement>) {
    if (plottedBars.length === 0) return;
    const svgX = pointerClientToSvgX(event.clientX, event.clientY, event.currentTarget, width, height);
    if (svgX === null) return;
    const idx = nearestXIndex(
      plottedBars.map((b) => ({ x: b.centerX })),
      svgX,
    );
    if (idx >= 0) setActiveIndex(idx);
  }

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (plottedBars.length === 0) return;
    const step = event.shiftKey ? 5 : 1;
    switch (event.key) {
      case 'ArrowRight': {
        event.preventDefault();
        setActiveIndex((cur) => (cur === null ? 0 : Math.min(plottedBars.length - 1, cur + step)));
        break;
      }
      case 'ArrowLeft': {
        event.preventDefault();
        setActiveIndex((cur) => (cur === null ? plottedBars.length - 1 : Math.max(0, cur - step)));
        break;
      }
      case 'Home': {
        event.preventDefault();
        setActiveIndex(0);
        break;
      }
      case 'End': {
        event.preventDefault();
        setActiveIndex(plottedBars.length - 1);
        break;
      }
      case 'Escape': {
        if (activeIndex !== null) {
          event.preventDefault();
          setActiveIndex(null);
        }
        break;
      }
    }
  }

  return (
    <div ref={containerRef} className="relative w-full min-w-0 max-w-full">
      {activeBar !== undefined && (
        <ChartTooltip
          heading={activeBar.bar.label}
          entries={[{ key: 'bar', label: seriesLabel, value: activeValueText, color, swatch: 'bar' }]}
          xRatio={width > 0 ? activeBar.centerX / width : 0.5}
        />
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={ariaLabel}
        aria-description={m.chart_scrub_aria({ title: ariaLabel })}
        tabIndex={0}
        className={`${svgClassName} block max-w-full touch-pan-y select-none rounded-sm`}
        onPointerDown={updateFromPointer}
        onPointerMove={updateFromPointer}
        onPointerLeave={() => setActiveIndex(null)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setActiveIndex(null);
        }}
        onKeyDown={onKeyDown}
      >
        {yTicks.map((tickValue) => {
          const y = Number((margins.top + ((safeMax - tickValue) / safeMax) * plotH).toFixed(1));
          return (
            <g key={tickValue}>
              <line
                x1={margins.left}
                x2={width - margins.right}
                y1={y}
                y2={y}
                stroke="var(--enduva-color-border)"
                strokeDasharray="3 3"
              />
              <text x={margins.left - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--enduva-color-muted)">
                {formatYTick(tickValue)}
              </text>
            </g>
          );
        })}

        {showBaseline && (
          <line
            x1={margins.left}
            x2={width - margins.right}
            y1={baselineY}
            y2={baselineY}
            stroke="var(--enduva-color-border)"
          />
        )}

        {activeBar !== undefined && (
          <line
            aria-hidden="true"
            data-chart-crosshair=""
            x1={activeBar.centerX}
            x2={activeBar.centerX}
            y1={margins.top}
            y2={baselineY}
            stroke="var(--enduva-color-outline)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}

        {plottedBars.map((item, index) => {
          const isDimmed = activeIndex !== null && activeIndex !== index;
          return (
            <rect
              key={item.bar.key}
              x={item.x}
              y={item.y}
              width={item.width}
              height={item.height}
              rx="2"
              fill={color}
              opacity={isDimmed ? 0.45 : 1}
            />
          );
        })}

        {visibleXTicks.map((tick, index) => {
          const x = Number((margins.left + tick.xRatio * plotW).toFixed(1));
          const anchor = tick.anchor ?? (index === 0 ? 'start' : index === visibleXTicks.length - 1 ? 'end' : 'middle');
          return (
            <text
              key={`${tick.xRatio}-${index}`}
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
        {focused && activeBar ? `${activeBar.bar.label}: ${seriesLabel} ${activeValueText}` : ''}
      </span>
    </div>
  );
}
