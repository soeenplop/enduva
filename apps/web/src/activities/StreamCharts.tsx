import type { ActivityStreams } from '@enduva/api-client';
import { type PointerEvent, useMemo, useState } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  type ActivityChartSummary,
  buildChartGeometry,
  buildChartSeries,
  type ChartBox,
  type ChartKind,
  type ChartSeries,
  clientPointToSvgX,
  nearestPointIndex,
} from './charts';
import { formatClock, formatElevation, formatPace } from './format';
import type { ActivitySport } from './model';
import { box } from './ui';

const CHART_BOX: ChartBox = { width: 640, height: 150, left: 54, right: 14, top: 12, bottom: 26 };

const STROKE: Record<ChartKind, string> = {
  pace: 'var(--enduva-color-primary)',
  speed: 'var(--enduva-color-primary)',
  heartRate: 'var(--enduva-color-accent)',
  elevation: 'var(--enduva-color-primary-container)',
};

const FILL: Record<ChartKind, string> = {
  pace: 'color-mix(in srgb, var(--enduva-color-primary) 12%, transparent)',
  speed: 'color-mix(in srgb, var(--enduva-color-primary) 12%, transparent)',
  heartRate: 'color-mix(in srgb, var(--enduva-color-accent) 12%, transparent)',
  elevation: 'color-mix(in srgb, var(--enduva-color-primary-container) 18%, transparent)',
};

function chartTitle(series: ChartSeries): string {
  switch (series.kind) {
    case 'pace':
      // The axis shows bare clock values: the title carries the unit, as on iOS (`Pace (min/km)`).
      return `${m.activity_chart_pace()} (min/${(series.unitM ?? 1000) === 1000 ? 'km' : `${series.unitM} m`})`;
    case 'speed':
      return m.activity_chart_speed();
    case 'heartRate':
      return m.activity_chart_hr();
    case 'elevation':
      return m.activity_chart_elevation();
  }
}

function formatChartValue(series: ChartSeries, value: number, locale: string): string {
  switch (series.kind) {
    case 'pace':
      return formatPace({ unitM: series.unitM ?? 1000, seconds: value });
    case 'speed':
      return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: 'kilometer-per-hour',
        maximumFractionDigits: 1,
        minimumFractionDigits: 1,
      }).format(value);
    case 'heartRate':
      return `${Math.round(value)} bpm`;
    case 'elevation':
      return formatElevation(value, locale);
  }
}

function formatAxisValue(series: ChartSeries, value: number, locale: string): string {
  switch (series.kind) {
    case 'pace':
      return formatClock(value);
    case 'speed':
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
    case 'heartRate':
      return String(Math.round(value));
    case 'elevation':
      return `${Math.round(value)} m`;
  }
}

/** Accessible SVG time-series charts (pace/speed, heart rate, elevation) from the activity's downsampled preview. */
export function StreamCharts({
  preview,
  sport,
  summary,
}: Readonly<{
  preview: ActivityStreams['preview'] | undefined;
  sport: ActivitySport;
  summary?: ActivityChartSummary;
}>) {
  const seriesList = useMemo(() => buildChartSeries(preview, sport, summary), [preview, sport, summary]);

  return (
    <section aria-labelledby="activity-charts-title" className={`${box} flex flex-col gap-4 p-4 lg:p-6`}>
      <h2 id="activity-charts-title" className="text-lead">
        {m.activity_charts_title()}
      </h2>
      {seriesList.length === 0 ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">
          {m.activity_charts_empty()}
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          {seriesList.map((series) => (
            <SeriesChart key={series.kind} series={series} />
          ))}
        </div>
      )}
    </section>
  );
}

function SeriesChart({ series }: Readonly<{ series: ChartSeries }>) {
  const locale = getLocale();
  const geometry = useMemo(() => buildChartGeometry(series, CHART_BOX), [series]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const title = chartTitle(series);
  // For inverted pace charts, `min` seconds is the fastest pace and `max` seconds is the slowest.
  const minText = formatChartValue(series, series.min, locale);
  const avgText = formatChartValue(series, series.avg, locale);
  const maxText = formatChartValue(series, series.max, locale);
  const avgLabel =
    series.avgSource === 'activity'
      ? m.activity_chart_avg({ value: avgText })
      : m.activity_chart_sample_avg({ value: avgText });
  const ariaLabel =
    series.avgSource === 'activity'
      ? m.activity_chart_aria({ title, min: minText, avg: avgText, max: maxText })
      : m.activity_chart_aria_sample({ title, min: minText, avg: avgText, max: maxText });
  const active = activeIndex !== null ? geometry.plotted[activeIndex] : undefined;

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const svg = event.currentTarget;
    const svgX = clientPointToSvgX(
      event.clientX,
      event.clientY,
      svg.getBoundingClientRect(),
      CHART_BOX.width,
      CHART_BOX.height,
      svg.getScreenCTM(),
    );
    if (svgX === null) return;
    setActiveIndex(nearestPointIndex(geometry.plotted, svgX));
  }

  return (
    <article className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-label font-semibold">{title}</h3>
        <p className="text-small text-muted tabular-nums">
          {active !== undefined
            ? m.activity_chart_cursor({
                time: formatClock(active.point.timeS),
                value: formatChartValue(series, active.point.value, locale),
              })
            : `${m.activity_chart_min({ value: minText })} · ${avgLabel} · ${m.activity_chart_max({ value: maxText })}`}
        </p>
      </div>
      <div className="rounded-md border border-border bg-surface-muted p-2">
        <svg
          viewBox={`0 0 ${CHART_BOX.width} ${CHART_BOX.height}`}
          role="img"
          aria-label={ariaLabel}
          className="h-36 w-full touch-none select-none sm:h-40"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActiveIndex(null)}
        >
          {geometry.yTicks.map((tick) => (
            <g key={tick.y}>
              <line
                x1={CHART_BOX.left}
                x2={CHART_BOX.width - CHART_BOX.right}
                y1={tick.y}
                y2={tick.y}
                stroke="var(--enduva-color-border)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={CHART_BOX.left - 8}
                y={tick.y + 4}
                textAnchor="end"
                fontSize="11"
                fill="var(--enduva-color-muted)"
              >
                {formatAxisValue(series, tick.value, locale)}
              </text>
            </g>
          ))}
          <path d={geometry.areaPath} fill={FILL[series.kind]} />
          <path
            d={geometry.linePath}
            fill="none"
            stroke={STROKE[series.kind]}
            strokeWidth="2.25"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {active !== undefined && (
            <g aria-hidden="true">
              <line
                x1={active.x}
                x2={active.x}
                y1={CHART_BOX.top}
                y2={CHART_BOX.height - CHART_BOX.bottom}
                stroke="var(--enduva-color-outline)"
                strokeWidth="1"
              />
              <circle
                cx={active.x}
                cy={active.y}
                r="4"
                fill={STROKE[series.kind]}
                stroke="var(--enduva-color-surface)"
                strokeWidth="2"
              />
            </g>
          )}
          {geometry.xTicks.map((tick, i) => (
            <text
              key={tick.x}
              x={tick.x}
              y={CHART_BOX.height - 6}
              textAnchor={i === 0 ? 'start' : i === geometry.xTicks.length - 1 ? 'end' : 'middle'}
              fontSize="11"
              fill="var(--enduva-color-muted)"
            >
              {formatClock(tick.timeS)}
            </text>
          ))}
        </svg>
      </div>
    </article>
  );
}
