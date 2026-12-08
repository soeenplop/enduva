import type { BodyMetric, BodyMetricTrend } from '@enduva/api-client';
import { BODY_METRIC_RANGES } from '@enduva/contracts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { buildChartGeometry, type ChartBox } from '../activities/charts';
import { card, controlClass, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { addBodyMetric, removeBodyMetric } from '../nutrition/body.functions';
import { addDays } from '../nutrition/diary';
import {
  browserTimeZone,
  ConsentRequired,
  formatDay,
  NutritionTabs,
  useToday,
  writeErrorText,
} from '../nutrition/DiaryUi';
import { loaded, weightsQuery, weightTrendQuery } from '../nutrition/queries';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

const ranges = [30, 90, 365] as const;
type Range = (typeof ranges)[number];

export const Route = createFileRoute('/nutrition/weight')({
  validateSearch: (search: Record<string, unknown>): { days?: Range } => {
    const days = Number(search['days']);
    return ranges.includes(days as Range) ? { days: days as Range } : {};
  },
  head: () => ({ meta: [{ title: `${m.weight_title()} · ${m.meta_title()}` }] }),
  component: WeightPage,
});

const formatKg = (value: number) =>
  m.weight_kg({
    kg: new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value),
  });

/** Body weight (task 3.6): the smoothed trend over a range, logging a weight and the logged values. */
function WeightPage() {
  const { userId } = Route.useRouteContext();
  const days = Route.useSearch().days ?? 90;
  const today = useToday();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader id="weight-title" title={m.weight_title()} subtitle={m.weight_subtitle()} />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {today === null ? (
          <p className="text-muted">{m.foods_loading()}</p>
        ) : (
          <>
            <LogWeight userId={userId} today={today} />
            <section aria-labelledby="weight-trend-title" className={`${card} flex flex-col gap-4`}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="weight-trend-title" className="text-lead font-bold">
                  {m.weight_trend()}
                </h2>
                <label className="flex flex-col gap-1 text-small font-semibold">
                  {m.weight_range()}
                  <select
                    value={days}
                    className={selectControl}
                    onChange={(e) =>
                      void navigate({
                        to: '/nutrition/weight',
                        search: { days: Number(e.target.value) as Range },
                        replace: true,
                      })
                    }
                  >
                    {ranges.map((d) => (
                      <option key={d} value={d}>
                        {m.weight_range_days({ days: d })}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <Trend userId={userId} from={addDays(today, -(days - 1))} to={today} />
            </section>
            <Weights userId={userId} from={addDays(today, -(days - 1))} to={today} />
          </>
        )}
      </div>
    </>
  );
}

function LogWeight({ userId, today }: Readonly<{ userId: string; today: string }>) {
  const write = useWrite(['body', userId], '/nutrition/weight');
  const hydrated = useHydrated();
  const [date, setDate] = useState(today);
  const [kg, setKg] = useState('');
  const [state, setState] = useState<Status | 'saved'>('idle');
  const [min, max] = BODY_METRIC_RANGES.weight;
  async function submit() {
    const value = Number(kg.replace(',', '.'));
    if (!Number.isFinite(value) || value < min || value > max || date > today)
      return setState({ error: m.weight_invalid({ min, max }) });
    setState('pending');
    // Today's weight at this moment; a past day's at noon, so it stays on that day in any time zone offset.
    const measuredAt = date === today ? new Date().toISOString() : new Date(`${date}T12:00:00`).toISOString();
    const result = await write(
      addBodyMetric({
        data: {
          userId,
          metric: {
            kind: 'weight',
            value: Math.round(value * 100) / 100,
            measuredAt,
            timeZone: browserTimeZone(),
            source: 'manual',
          },
        },
      }),
    );
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    setKg('');
    setState('saved');
  }
  return (
    <section aria-labelledby="weight-log-title" className={card}>
      <h2 id="weight-log-title" className="mb-3 text-lead font-bold">
        {m.weight_log()}
      </h2>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.weight_value()}
          <input
            type="number"
            inputMode="decimal"
            min={min}
            max={max}
            step="0.1"
            required
            value={kg}
            className={`${controlClass} w-32`}
            onChange={(e) => setKg(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.weight_date()}
          <input
            type="date"
            max={today}
            required
            value={date}
            className={controlClass}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <button type="submit" className={`${primaryButton} min-h-11`} disabled={!hydrated || state === 'pending'}>
          {m.weight_save()}
        </button>
      </form>
      {state === 'saved' ? (
        <p role="status" className="mt-2 text-success">
          {m.weight_saved()}
        </p>
      ) : (
        typeof state === 'object' && (
          <p role="alert" className="mt-2 text-danger">
            {state.error}
          </p>
        )
      )}
    </section>
  );
}

function Trend({ userId, from, to }: Readonly<{ userId: string; from: string; to: string }>) {
  const query = useQuery(weightTrendQuery(userId, from, to));
  useAccountGuard([query.data], '/nutrition/weight');
  if (query.isError) return <LoadError message={m.weight_error()} onRetry={() => void query.refetch()} />;
  if (query.data === 'consent_required') return <ConsentRequired text={m.weight_consent()} />;
  const trend = loaded(query.data);
  if (trend === undefined) return <p className="text-muted">{m.foods_loading()}</p>;
  if (trend.days.length === 0)
    return <p className="rounded-md border border-border bg-surface-muted p-4 text-muted">{m.weight_empty()}</p>;
  return <WeightChart trend={trend} from={from} to={to} />;
}

const BOX: ChartBox = { width: 640, height: 200, left: 56, right: 16, top: 12, bottom: 26 };
const axisLabel = { fontSize: 11, fill: 'var(--enduva-color-muted)' } as const;
const dayS = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

/** The daily values as dots and the smoothed trend as a line over the whole range; a list for screen readers. */
export function WeightChart({ trend, from, to }: Readonly<{ trend: BodyMetricTrend; from: string; to: string }>) {
  const all = trend.days.flatMap((d) => [d.value, d.trend]);
  const series = (key: 'value' | 'trend') => ({
    // The range's ends anchor the time axis, so the chart always spans the chosen range.
    points: [
      { timeS: dayS(from), value: Number.NaN },
      ...trend.days.map((d) => ({ timeS: dayS(d.date), value: d[key] })),
      { timeS: dayS(to), value: Number.NaN },
    ],
    min: Math.min(...all),
    max: Math.max(...all),
    invertY: false,
  });
  const values = buildChartGeometry(series('value'), BOX).plotted.filter((p) => !Number.isNaN(p.point.value));
  const line = buildChartGeometry(series('trend'), BOX).plotted.filter((p) => !Number.isNaN(p.point.value));
  const { yTicks } = buildChartGeometry(series('trend'), BOX);
  const path = line.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`).join(' ');
  const last = trend.days.at(-1)!;
  return (
    <figure className="flex flex-col gap-2" data-chart="weight">
      <dl className="flex flex-wrap gap-6">
        <div>
          <dt className="text-small text-muted">{m.weight_latest()}</dt>
          <dd className="font-headline text-lead font-bold tabular-nums">{formatKg(last.value)}</dd>
        </div>
        <div>
          <dt className="text-small text-muted">{m.weight_trend_value()}</dt>
          <dd className="font-headline text-lead font-bold tabular-nums">{formatKg(last.trend)}</dd>
        </div>
      </dl>
      <svg
        viewBox={`0 0 ${BOX.width} ${BOX.height}`}
        role="img"
        aria-label={m.weight_chart_aria({
          count: trend.days.length,
          from: formatDay(from, 'short'),
          to: formatDay(to, 'short'),
          trend: formatKg(last.trend),
        })}
        className="h-52 w-full"
      >
        {yTicks.map((tick) => (
          <g key={tick.y}>
            <line
              x1={BOX.left}
              x2={BOX.width - BOX.right}
              y1={tick.y}
              y2={tick.y}
              stroke="var(--enduva-color-border)"
              strokeDasharray="3 3"
            />
            <text x={BOX.left - 6} y={tick.y + 4} textAnchor="end" {...axisLabel}>
              {formatKg(tick.value)}
            </text>
          </g>
        ))}
        {values.map((p) => (
          <circle key={p.point.timeS} cx={p.x} cy={p.y} r="3" fill="var(--enduva-color-muted)" opacity="0.7" />
        ))}
        <path d={path} fill="none" stroke="var(--enduva-color-secondary)" strokeWidth="2.5" strokeLinejoin="round" />
        <text x={BOX.left} y={BOX.height - 6} {...axisLabel}>
          {formatDay(from, 'short')}
        </text>
        <text x={BOX.width - BOX.right} y={BOX.height - 6} textAnchor="end" {...axisLabel}>
          {formatDay(to, 'short')}
        </text>
      </svg>
      <p className="flex flex-wrap gap-4 text-small text-muted" aria-hidden="true">
        <span className="flex items-center gap-1">
          <span className="inline-block size-2 rounded-full bg-muted" />
          {m.weight_legend_values()}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-0.5 w-4 bg-secondary" />
          {m.weight_legend_trend()}
        </span>
      </p>
      <ul className="sr-only">
        {trend.days.map((d) => (
          <li key={d.date}>
            {m.weight_point({ date: formatDay(d.date, 'short'), value: formatKg(d.value), trend: formatKg(d.trend) })}
          </li>
        ))}
      </ul>
    </figure>
  );
}

function Weights({ userId, from, to }: Readonly<{ userId: string; from: string; to: string }>) {
  const query = useQuery(weightsQuery(userId, from, to));
  useAccountGuard([query.data], '/nutrition/weight');
  if (query.isError) return <LoadError message={m.weight_values_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined || items.length === 0) return null;
  return (
    <section aria-labelledby="weight-list-title" className="flex flex-col gap-2">
      <h2 id="weight-list-title" className="text-lead font-bold">
        {m.weight_values()}
      </h2>
      <ul className={`${box} divide-y divide-border`}>
        {items.slice(0, 50).map((metric) => (
          <WeightRow key={metric.id} userId={userId} metric={metric} />
        ))}
      </ul>
    </section>
  );
}

function WeightRow({ userId, metric }: Readonly<{ userId: string; metric: BodyMetric }>) {
  const write = useWrite(['body', userId], '/nutrition/weight');
  const [state, setState] = useState<Status>('idle');
  const when = new Intl.DateTimeFormat(getLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: metric.timeZone,
  }).format(new Date(metric.measuredAt));
  async function remove() {
    setState('pending');
    const result = await write(removeBodyMetric({ data: { userId, id: metric.id, version: metric.version } }));
    setState(result.ok || result.error === 'not_found' ? 'idle' : { error: writeErrorText(result.error) });
  }
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-2">
      <span className="min-w-0 flex-1">
        <span className="font-semibold tabular-nums">{formatKg(metric.value)}</span>
        <span className="ml-2 text-small text-muted">
          {when}
          {metric.source === 'healthkit' && ` · ${m.weight_source_healthkit()}`}
        </span>
      </span>
      <button
        type="button"
        className={`${secondaryButton} size-11 p-0`}
        aria-label={m.weight_delete({ value: formatKg(metric.value), when })}
        disabled={state === 'pending'}
        onClick={() => void remove()}
      >
        <Icon name="delete" size={18} />
      </button>
      {typeof state === 'object' && (
        <p role="alert" className="w-full text-small text-danger">
          {state.error}
        </p>
      )}
    </li>
  );
}
