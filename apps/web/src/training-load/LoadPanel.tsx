import { useState } from 'react';
import { formState, formBands } from '@enduva/domain';
import { InteractiveBarChart, InteractiveLineChart } from '../charts';
import type { ThresholdKey } from '@enduva/api-client';
import { type Day, dayDate } from '../activities/time';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formAxis, loadForecast, type LoadView, type Metric, metrics, weeklyLoad } from './model';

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

/** The unit of a load model, e.g. "TRIMP" (an unknown model reads as the TRIMP^exp default, ADR-0008). */
export const loadUnit = (model: string) => (model === 'tss' ? m.load_unit_tss() : m.load_unit_trimp());

/** The chart, weekly bars and labels for one loaded range; split out so tests can render it from fixture data. */
export function LoadPanel({ view, from, to }: Readonly<{ view: LoadView; from: Day; to: Day }>) {
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short' });
  const last = view.days.at(-1);
  const [selection, select] = useState<number | null>(null);
  const [changes, setChanges] = useState(new Map<Day, number>());
  const future = loadForecast(view, to, changes);
  const simulating = changes.size > 0 && future.length > 0;
  const forecastLabel = simulating ? m.load_simulation() : m.load_forecast();
  const days = [...view.days, ...future];
  const selected = days.find((d) => dayDate(d.date).getTime() === selection) ?? last;
  const original = loadForecast(view, to).find((d) => d.date === selected?.date);
  const unit = loadUnit(view.model);
  const bands = view.formBands ?? formBands(view.model === 'tss' ? 'tss' : 'trimp');
  const labels = { fresh: m.today_form_fresh, balanced: m.today_form_balanced, fatigued: m.today_form_fatigued };
  const colors = { fresh: '#169660', balanced: 'var(--enduva-color-primary)', fatigued: '#dc6648' };
  const zones = ['fatigued', 'balanced', 'fresh'] as const;
  return (
    <>
      {view.pending && (
        <p role="status" className="rounded-md border border-border bg-surface-muted p-3 text-body-md">
          {m.load_pending()}
        </p>
      )}
      {last === undefined || !selected ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-body-md text-muted">{m.load_empty()}</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 text-small font-semibold">
            {selected.date > to && (
              <span>
                {forecastLabel} · {number.format(selected.load)} {loadUnit(view.model)}
              </span>
            )}
            <time dateTime={selected.date}>{date.format(dayDate(selected.date))}</time>
            <span>· {labels[formState(selected.tsb, bands)]()}</span>
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            {metrics.map((metric) => (
              <div key={metric} className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="w-5"
                  style={{
                    borderTop:
                      '3px ' +
                      (metric === 'ctl' ? 'solid' : metric === 'atl' ? 'dashed' : 'dotted') +
                      ' ' +
                      COLOR[metric],
                  }}
                />
                <dt className="text-small text-muted">{metricName[metric]()}</dt>
                <dd className="font-headline text-lead font-bold tabular-nums">{number.format(selected[metric])}</dd>
              </div>
            ))}
          </dl>
          <LoadChart
            view={{ ...view, days }}
            from={from}
            to={to}
            date={date}
            number={number}
            select={select}
            forecastLabel={forecastLabel}
            colors={colors}
          />
          <input
            className="w-full accent-primary"
            type="range"
            min={0}
            max={days.length - 1}
            aria-label={m.load_day()}
            aria-valuetext={[
              ...(selected.date > to ? [forecastLabel, number.format(selected.load) + ' ' + unit] : []),
              date.format(dayDate(selected.date)),
              ...metrics.map((metric) => metricName[metric]() + ' ' + number.format(selected[metric])),
            ].join(', ')}
            value={days.indexOf(selected)}
            onChange={(event) => select(dayDate(days[event.currentTarget.valueAsNumber]!.date).getTime())}
          />
          <div className="flex flex-wrap gap-3 text-small">
            TSB
            {zones.map((zone) => (
              <span key={zone}>
                <span aria-hidden="true" style={{ color: colors[zone] }}>
                  ●{' '}
                </span>
                {labels[zone]()}
              </span>
            ))}
          </div>
          {future.length > 0 && (
            <p className="text-small text-muted">
              {simulating ? m.load_simulation() : view.plannedLoads?.length ? m.load_plan() : m.load_scenario()}{' '}
              {view.plannedLoads?.some((day) => day.incomplete) && m.load_incomplete()}
            </p>
          )}
          {future.length > 0 && (
            <div className="flex flex-col gap-2 rounded-md border border-border p-3 text-small">
              {original && selected.date > to ? (
                <>
                  <span>
                    {m.load_baseline()} · {number.format(original.load)} {unit} · CTL {number.format(original.ctl)} ·
                    ATL {number.format(original.atl)} · TSB {number.format(original.tsb)}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {[0, Math.max(0, selected.load - 10), selected.load + 10].map((value, index) => (
                      <button
                        type="button"
                        className="rounded-md border border-border px-3 py-2 disabled:opacity-50"
                        key={['rest', 'minus', 'plus'][index]}
                        disabled={value === selected.load}
                        onClick={() => {
                          const next = new Map(changes);
                          if (Math.abs(value - original.load) < 1e-8) next.delete(selected.date);
                          else next.set(selected.date, value);
                          setChanges(next);
                        }}
                      >
                        {index === 0 ? m.load_rest() : (index === 1 ? '−10 ' : '+10 ') + unit}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  className="self-start py-2 font-semibold text-primary"
                  onClick={() => select(dayDate(future[0]!.date).getTime())}
                >
                  {m.load_simulate()}
                </button>
              )}
              {simulating && (
                <button
                  type="button"
                  className="self-start py-2 font-semibold text-primary"
                  onClick={() => setChanges(new Map())}
                >
                  {m.load_reset()}
                </button>
              )}
              <span className="text-muted">{m.load_preview()}</span>
            </div>
          )}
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

function LoadChart({
  forecastLabel,
  view,
  from,
  to,
  date,
  number,
  select,
  colors,
}: ChartProps & {
  forecastLabel: string;
  select: (x: number) => void;
  colors: Record<'fresh' | 'balanced' | 'fatigued', string>;
}) {
  const end = view.days.at(-1)!.date;

  const last = view.days.findLast((d) => d.date <= to)!;
  const { fresh, fatigued } = view.formBands ?? formBands(view.model === 'tss' ? 'tss' : 'trimp');
  const { min, max, ticks } = formAxis(view.days, fresh, fatigued);
  const x = (day: Day) => dayDate(day).getTime();
  return (
    <InteractiveLineChart
      key={from}
      ariaLabel={m.load_chart_aria({
        ctl: number.format(last.ctl),
        atl: number.format(last.atl),
        tsb: number.format(last.tsb),
      })}
      series={metrics.map((metric) => ({
        id: metric,
        label: metricName[metric](),
        color: COLOR[metric],
        ...(metric === 'ctl' ? {} : { strokeDasharray: metric === 'atl' ? '6 3' : '2 3' }),
        points: view.days.map((d) => ({ x: x(d.date), y: d[metric] })),
        formatValue: (v: number) => number.format(v),
        showPoints: view.days.length === 1,
      }))}
      xDomain={[x(from), x(end)]}
      onActiveXChange={(value) => {
        if (value !== null) select(value);
      }}
      {...(end > to ? { forecastFrom: x(to) } : {})}
      bands={[
        { low: min, high: fatigued, color: colors.fatigued },
        { low: fatigued, high: fresh, color: colors.balanced },
        { low: fresh, high: max, color: colors.fresh },
      ]}
      yDomain={[min, max]}
      yTicks={ticks}
      xTicks={[
        { value: x(from), label: date.format(x(from)), anchor: 'start' },
        { value: x(end), label: date.format(x(end)), anchor: 'end' },
      ]}
      formatYTick={(v) => number.format(v)}
      formatTooltipHeading={(v) => (v > x(to) ? forecastLabel + ' · ' + date.format(v) : date.format(v))}
      emphasizeZero
    />
  );
}

function WeeklyBars({ view, from, to, date, number }: ChartProps) {
  const weeks = weeklyLoad(view.days, from, to);
  const max = Math.max(1, ...weeks.map((w) => w.load));
  const label = m.load_weekly_unit({ unit: loadUnit(view.model) });
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-label font-semibold">{m.load_weekly_unit({ unit: loadUnit(view.model) })}</figcaption>
      <InteractiveBarChart
        key={from}
        ariaLabel={label}
        seriesLabel={label}
        bars={weeks.map((w) => ({ key: w.week, label: date.format(dayDate(w.week)), value: w.load }))}
        maxValue={max}
        yTicks={[max, 0]}
        xTicks={[{ xRatio: 0, label: date.format(dayDate(weeks[0]!.week)), anchor: 'start' }]}
        formatYTick={(v) => number.format(v)}
      />
      <ul className="sr-only">
        {weeks.map((w) => (
          <li key={w.week}>{m.load_week_item({ week: date.format(dayDate(w.week)), load: number.format(w.load) })}</li>
        ))}
      </ul>
    </figure>
  );
}
