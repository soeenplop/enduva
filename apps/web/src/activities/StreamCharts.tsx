import type { ActivityStreams } from '@enduva/api-client';
import { useMemo, useState } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  type ActivityChartSummary,
  buildChartGeometry,
  buildChartSeries,
  type ChartBox,
  type ChartKind,
  type ChartSeries,
} from './charts';
import { formatClock, formatElevation, formatPace } from './format';
import type { ActivitySport } from './model';
import {
  InteractiveLineChart,
  stepZoomWindow,
  type TimeWindow,
  downsampleLttb,
  sliceTimeWindow,
  targetPointsForWidth,
  useChartWidth,
} from '../charts';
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

  const [cursor, setCursor] = useState<number | null>(null);
  const [zoom, setZoom] = useState<TimeWindow | null>(null);
  const bounds = {
    startS: Math.min(...seriesList.map((s) => s.points[0]!.timeS)),
    endS: Math.max(...seriesList.map((s) => s.points.at(-1)!.timeS)),
  };
  const visible = zoom ?? bounds;
  function changeZoom(next: TimeWindow | null) {
    setCursor(null);
    setZoom(next);
  }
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
          <div className="flex flex-wrap items-center gap-2 text-small">
            <button
              type="button"
              className="min-h-11 min-w-11 rounded-md border border-border disabled:opacity-50"
              aria-label={m.chart_zoom_in()}
              disabled={visible.endS - visible.startS <= 10}
              onClick={() => changeZoom(stepZoomWindow(bounds, zoom, 0.5, cursor))}
            >
              +
            </button>
            <button
              type="button"
              className="min-h-11 min-w-11 rounded-md border border-border disabled:opacity-50"
              aria-label={m.chart_zoom_out()}
              disabled={!zoom}
              onClick={() => changeZoom(stepZoomWindow(bounds, zoom, 2, cursor))}
            >
              −
            </button>
            {zoom && (
              <button type="button" className="min-h-11 px-2 text-primary underline" onClick={() => changeZoom(null)}>
                {m.chart_zoom_reset()}
              </button>
            )}
            <span className="text-muted" role="status">
              {zoom
                ? m.chart_zoom_window({ from: formatClock(zoom.startS), to: formatClock(zoom.endS) })
                : m.chart_zoom_hint()}
            </span>
          </div>
          {seriesList.map((series) => (
            <SeriesChart
              key={series.kind}
              series={series}
              visible={visible}
              cursor={cursor}
              onCursor={setCursor}
              onZoom={changeZoom}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function SeriesChart({
  series,
  visible,
  cursor,
  onCursor,
  onZoom,
}: Readonly<{
  series: ChartSeries;
  visible: TimeWindow;
  cursor: number | null;
  onCursor: (v: number | null) => void;
  onZoom: (v: TimeWindow | null) => void;
}>) {
  const locale = getLocale();
  const { startS, endS } = visible;
  const { containerRef, width } = useChartWidth();
  const cap = targetPointsForWidth(width);
  const ticks = useMemo(() => buildChartGeometry(series, CHART_BOX).yTicks.map((t) => t.value), [series]);
  const points = useMemo(
    () =>
      downsampleLttb(
        sliceTimeWindow(series.points, { startS, endS }),
        cap,
        (p) => p.timeS,
        (p) => p.value,
      ).map((p) => ({ x: p.timeS, y: p.value })),
    [series, startS, endS, cap],
  );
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
  return (
    <article className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="text-label font-semibold">{title}</h3>
        <p className="text-small text-muted tabular-nums">
          {m.activity_chart_min({ value: minText })} · {avgLabel} · {m.activity_chart_max({ value: maxText })}
        </p>
      </div>
      <div ref={containerRef} className="rounded-md border border-border bg-surface-muted p-2">
        {points.length === 0 ? (
          <p className="text-small text-muted">{m.activity_charts_empty()}</p>
        ) : (
          <InteractiveLineChart
            ariaLabel={ariaLabel}
            height={150}
            svgClassName="w-full"
            margins={CHART_BOX}
            series={[
              {
                id: series.kind,
                label: title,
                points,
                color: STROKE[series.kind],
                areaFill: FILL[series.kind],
                showPoints: points.length === 1,
                formatValue: (v) => formatChartValue(series, v, locale),
              },
            ]}
            xDomain={[startS, endS]}
            yDomain={[Math.min(...ticks), Math.max(...ticks)]}
            yTicks={ticks}
            xTicks={[
              { value: startS, label: formatClock(startS), anchor: 'start' },
              { value: (startS + endS) / 2, label: formatClock((startS + endS) / 2) },
              { value: endS, label: formatClock(endS), anchor: 'end' },
            ]}
            formatYTick={(v) => formatAxisValue(series, v, locale)}
            formatTooltipHeading={formatClock}
            invertY={series.invertY}
            activeX={cursor}
            onActiveXChange={onCursor}
            enableZoom
            onZoomSelect={(a, b) => {
              if (b - a >= 10) onZoom({ startS: a, endS: b });
            }}
            onZoomReset={() => onZoom(null)}
          />
        )}
      </div>
    </article>
  );
}
