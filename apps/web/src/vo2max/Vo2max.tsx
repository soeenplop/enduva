import type { Vo2maxTrend } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChartRangeSelector, InteractiveLineChart } from '../charts';
import { useState } from 'react';
import { type Day, dayDate } from '../activities/time';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type Box, type LoadRange, rangeOf, ranges } from '../training-load/model';
import { vo2maxQuery } from './functions';
import { vo2maxChart } from './model';

const CHART: Box = { width: 640, height: 160, left: 40, right: 12, top: 10, bottom: 24 };
const COLOR = 'var(--enduva-color-primary)';

const rangeName: Record<LoadRange, () => string> = {
  '7d': m.chart_range_7d,
  '30d': m.chart_range_30d,
  '90d': m.chart_range_90d,
  '6w': m.load_range_6w,
  '1y': m.load_range_1y,
};

/** The VO2max section of the endurance page: range picker, then the trend for the chosen range. */
export function Vo2maxSection({ userId, today }: Readonly<{ userId: string; today: Day }>) {
  // VO2max moves slowly, so the year is the default view.
  const [range, setRange] = useState<LoadRange>('1y');
  const { from, to } = rangeOf(range, today);
  const query = useQuery(vo2maxQuery(userId, { from, to }));
  useAccountGuard([query.data]);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const data = query.data;
  return (
    <section aria-labelledby="vo2max-title" aria-busy={data === undefined} className={`${box} flex flex-col gap-4 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="vo2max-title" className="text-lead">
          {m.vo2max_title()}
        </h2>
        {data !== 'consent_required' && (
          <ChartRangeSelector
            label={m.load_range()}
            options={ranges.map((value) => ({ value, label: rangeName[value]() }))}
            value={range}
            onChange={setRange}
          />
        )}
      </div>
      {data === 'consent_required' ? (
        <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border bg-surface-muted p-4 text-body-md">
          {m.vo2max_consent()}
          <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
            {m.endurance_consent_link()}
          </Link>
        </p>
      ) : (
        typeof data === 'object' && data !== null && <Vo2maxPanel trend={data} from={from} to={to} />
      )}
    </section>
  );
}

/** The latest value, the chart and its legend for one loaded range; split out so tests can render it. */
export function Vo2maxPanel({ trend, from, to }: Readonly<{ trend: Vo2maxTrend; from: Day; to: Day }>) {
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const short = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const chart = vo2maxChart(trend.days, from, to, CHART);
  const last = chart.points.at(-1);
  if (last === undefined)
    return (
      <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">{m.vo2max_empty()}</p>
    );
  return (
    <>
      <dl className="flex flex-wrap items-baseline gap-x-2">
        <dt className="text-small text-muted">{m.vo2max_latest()}</dt>
        <dd className="font-headline text-lead font-bold tabular-nums">
          {number.format(last.value)} <span className="text-small font-normal text-muted">{m.vo2max_unit()}</span>
          {last.estimate && <span className="ml-1 text-small font-normal text-muted">{m.vo2max_estimate_mark()}</span>}
        </dd>
      </dl>
      <InteractiveLineChart
        key={from}
        ariaLabel={m.vo2max_chart_aria({
          count: String(chart.points.length),
          value: number.format(last.value),
          date: short.format(dayDate(last.date)),
        })}
        series={[
          {
            id: 'vo2max',
            label: m.vo2max_title(),
            color: COLOR,
            showPoints: true,
            pointRadius: 3.5,
            points: chart.points.map((p) => ({
              x: Date.parse(p.date),
              y: p.value,
              hollow: p.estimate,
              formattedValue: number.format(p.value) + (p.estimate ? ' ' + m.vo2max_estimate_mark() : ''),
            })),
          },
        ]}
        xDomain={[Date.parse(from), Date.parse(to)]}
        yDomain={[Math.min(...chart.yTicks.map((t) => t.value)), Math.max(...chart.yTicks.map((t) => t.value))]}
        yTicks={chart.yTicks.map((t) => t.value)}
        xTicks={[
          { value: Date.parse(from), label: short.format(dayDate(from)), anchor: 'start' },
          { value: Date.parse(to), label: short.format(dayDate(to)), anchor: 'end' },
        ]}
        formatYTick={(v) => number.format(v)}
        formatTooltipHeading={(v) => short.format(v)}
      />

      <ul className="flex flex-wrap gap-x-6 gap-y-1 text-small text-muted">
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-pill border-[1.5px]"
            style={{ background: COLOR, borderColor: COLOR }}
          />
          {m.vo2max_apple()}
        </li>
        <li className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="size-2.5 rounded-pill border-[1.5px] bg-surface"
            style={{ borderColor: COLOR }}
          />
          {m.vo2max_estimate()}
        </li>
      </ul>
      <p className="text-small text-muted">{m.vo2max_estimate_note()}</p>
    </>
  );
}
