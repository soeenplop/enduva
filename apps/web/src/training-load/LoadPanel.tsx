import type { ThresholdKey } from '@enduva/api-client';
import { type Day, dayDate } from '../activities/time';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type Box, loadLines, type LoadView, type Metric, metrics, weeklyLoad } from './model';

const LINES: Box = { width: 640, height: 180, left: 40, right: 12, top: 10, bottom: 24 };
const BARS: Box = { width: 640, height: 110, left: 40, right: 12, top: 8, bottom: 22 };

/** Data colors (design system): fitness in the endurance color, fatigue in the accent, form as the third series. */
const COLOR: Record<Metric, string> = {
  ctl: 'var(--enduva-color-primary)',
  atl: 'var(--enduva-color-accent)',
  tsb: 'var(--enduva-color-outline)',
};

const metricName: Record<Metric, () => string> = { ctl: m.load_ctl, atl: m.load_atl, tsb: m.load_tsb };
const thresholdName: Record<ThresholdKey, () => string> = {
  hrMax: m.load_threshold_hr_max,
  hrRest: m.load_threshold_hr_rest,
  lthr: m.load_threshold_lthr,
  thresholdSpeedMps: m.load_threshold_pace,
  cssMps: m.load_threshold_css,
};

const axisLabel = { fontSize: 11, fill: 'var(--enduva-color-muted)' } as const;

/** The unit of a load model, e.g. "TRIMP" (an unknown model reads as the TRIMP^exp default, ADR-0008). */
export const loadUnit = (model: string) => (model === 'tss' ? m.load_unit_tss() : m.load_unit_trimp());

/** The chart, weekly bars and labels for one loaded range; split out so tests can render it from fixture data. */
export function LoadPanel({ view, from, to }: Readonly<{ view: LoadView; from: Day; to: Day }>) {
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const last = view.days.at(-1);
  return (
    <>
      {view.pending && (
        <p role="status" className="rounded-md border border-border bg-surface-muted p-3 text-body-md">
          {m.load_pending()}
        </p>
      )}
      {last === undefined ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">{m.load_empty()}</p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {metrics.map((metric) => (
              <div key={metric} className="flex items-center gap-2">
                <span aria-hidden="true" className="h-1 w-4 rounded-pill" style={{ background: COLOR[metric] }} />
                <dt className="text-small text-muted">{metricName[metric]()}</dt>
                <dd className="font-headline text-lead font-bold tabular-nums">{number.format(last[metric])}</dd>
              </div>
            ))}
          </dl>
          <LoadChart view={view} from={from} to={to} date={date} number={number} />
          <WeeklyBars view={view} from={from} to={to} date={date} number={number} />
        </>
      )}
      <p className="text-small text-muted">{view.model === 'tss' ? m.load_methods() : m.load_methods_trimp()}</p>
      <p className="flex flex-wrap items-baseline justify-between gap-2 text-small text-muted">
        <span>
          {view.estimated.length > 0
            ? m.load_estimated({ values: view.estimated.map((key) => thresholdName[key]()).join(', ') })
            : view.hasThresholds === false
              ? m.load_no_thresholds()
              : m.load_user_set()}
        </span>
        <a href="/profile#thresholds" className="font-semibold text-primary underline">
          {m.activity_load_manage_thresholds()}
        </a>
      </p>
    </>
  );
}

interface ChartProps {
  readonly view: LoadView;
  readonly from: Day;
  readonly to: Day;
  readonly date: Intl.DateTimeFormat;
  readonly number: Intl.NumberFormat;
}

function LoadChart({ view, from, to, date, number }: ChartProps) {
  const lines = loadLines(view.days, from, to, LINES);
  const last = view.days.at(-1)!;
  return (
    <svg
      viewBox={`0 0 ${LINES.width} ${LINES.height}`}
      role="img"
      aria-label={m.load_chart_aria({
        ctl: number.format(last.ctl),
        atl: number.format(last.atl),
        tsb: number.format(last.tsb),
      })}
      className="h-44 w-full"
    >
      {lines.yTicks.map((tick) => (
        <g key={tick.y}>
          <line
            x1={LINES.left}
            x2={LINES.width - LINES.right}
            y1={tick.y}
            y2={tick.y}
            stroke="var(--enduva-color-border)"
            strokeDasharray={tick.value === 0 ? undefined : '3 3'}
          />
          <text x={LINES.left - 6} y={tick.y + 4} textAnchor="end" {...axisLabel}>
            {number.format(tick.value)}
          </text>
        </g>
      ))}
      {metrics.map((metric) => (
        <path
          key={metric}
          d={lines.paths[metric]}
          fill="none"
          stroke={COLOR[metric]}
          strokeWidth="2"
          strokeLinejoin="round"
        />
      ))}
      <text x={LINES.left} y={LINES.height - 6} {...axisLabel}>
        {date.format(dayDate(from))}
      </text>
      <text x={LINES.width - LINES.right} y={LINES.height - 6} textAnchor="end" {...axisLabel}>
        {date.format(dayDate(to))}
      </text>
    </svg>
  );
}

function WeeklyBars({ view, from, to, date, number }: ChartProps) {
  const weeks = weeklyLoad(view.days, from, to);
  const max = Math.max(1, ...weeks.map((w) => w.load));
  const plotW = BARS.width - BARS.left - BARS.right;
  const plotH = BARS.height - BARS.top - BARS.bottom;
  const slot = plotW / weeks.length;
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-label font-semibold">{m.load_weekly_unit({ unit: loadUnit(view.model) })}</figcaption>
      <svg viewBox={`0 0 ${BARS.width} ${BARS.height}`} className="h-28 w-full" aria-hidden="true">
        <text x={BARS.left - 6} y={BARS.top + 4} textAnchor="end" {...axisLabel}>
          {number.format(max)}
        </text>
        {weeks.map((w, i) => {
          const h = (w.load / max) * plotH;
          return (
            <rect
              key={w.week}
              x={BARS.left + i * slot + slot * 0.15}
              y={BARS.top + plotH - h}
              width={slot * 0.7}
              height={h}
              rx="2"
              fill="var(--enduva-color-primary)"
            />
          );
        })}
        <text x={BARS.left} y={BARS.height - 6} {...axisLabel}>
          {date.format(dayDate(weeks[0]!.week))}
        </text>
      </svg>
      <ul className="sr-only">
        {weeks.map((w) => (
          <li key={w.week}>{m.load_week_item({ week: date.format(dayDate(w.week)), load: number.format(w.load) })}</li>
        ))}
      </ul>
    </figure>
  );
}
