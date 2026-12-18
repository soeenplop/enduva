import type { ExerciseProgress, ExerciseProgressRecord, StrengthRecordKind } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { InteractiveBarChart, InteractiveLineChart, ChartRangeSelector } from '../charts';
import { LoadError, useAccountGuard } from '../activities/ui';
import { card, useHydrated } from '../components/form';
import { ConsentRequired } from '../consent/ConsentRequired';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type Box, type ProgressMetric, progressChart, sessionsInRange } from './progress';
import { exerciseProgressQuery } from './queries';
import { formatKg } from './workout-summary';

const BOX: Box = { width: 640, height: 180, left: 60, right: 16, top: 10, bottom: 24 };

const recordName: Record<StrengthRecordKind, () => string> = {
  max_weight: m.progress_record_max_weight,
  est_1rm: m.progress_record_est_1rm,
  max_volume_set: m.progress_record_max_volume_set,
  max_reps: m.progress_record_max_reps,
};

/** SSR and hydration agree on UTC, then display and filter by the device calendar. */
const dateFormat = (locale: string, timeZone: string) =>
  new Intl.DateTimeFormat(locale, { timeZone, day: 'numeric', month: 'short', year: 'numeric' });

/** The progress section of an exercise page: loads the user's progress and shows `ProgressPanel`. */
export function ExerciseProgressSection({ userId, exerciseId }: Readonly<{ userId: string; exerciseId: string }>) {
  const query = useQuery(exerciseProgressQuery(userId, exerciseId));
  useAccountGuard([query.data], `/strength/exercises/${exerciseId}`);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.data === 'consent_required') return <ConsentRequired text={m.progress_consent()} />;
  const progress = typeof query.data === 'object' && query.data !== null ? query.data : undefined;
  return (
    <section
      aria-labelledby="progress-title"
      aria-busy={progress === undefined}
      className={`${card} flex flex-col gap-4`}
    >
      <h2 id="progress-title" className="text-lead font-bold">
        {m.progress_title()}
      </h2>
      {progress === undefined ? (
        <p className="text-muted">{m.strength_loading()}</p>
      ) : (
        <ProgressPanel progress={progress} />
      )}
    </section>
  );
}

/** Records and charts of one loaded progress; split out so tests can render it from fixture data. */
export function ProgressPanel({ progress }: Readonly<{ progress: ExerciseProgress }>) {
  const locale = getLocale();
  const [days, setDays] = useState(0);
  const timeZone = useHydrated() ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'UTC';
  const date = dateFormat(locale, timeZone);
  const visible = { ...progress, sessions: sessionsInRange(progress.sessions, days, timeZone) };
  if (progress.sessions.length === 0)
    return <p className="rounded-md border border-border bg-surface-muted p-4 text-muted">{m.progress_empty()}</p>;
  const kg = (value: number) => formatKg(value, locale);
  return (
    <>
      <Records records={progress.records} locale={locale} date={date} />
      <ChartRangeSelector
        label={m.load_range()}
        value={days}
        onChange={setDays}
        options={[
          { value: 7, label: m.chart_range_7d() },
          { value: 30, label: m.chart_range_30d() },
          { value: 90, label: m.chart_range_90d() },
          { value: 365, label: m.chart_range_1y() },
          { value: 0, label: m.chart_range_all() },
        ]}
      />
      <Chart
        key={'max' + days}
        date={date}
        progress={visible}
        metric="estOneRepMaxKg"
        title={m.progress_one_rep_max()}
        format={kg}
      />
      <Chart key={days} date={date} progress={visible} metric="volumeKg" title={m.progress_volume()} format={kg} />
      <p className="text-small text-muted">{m.progress_methods()}</p>
    </>
  );
}

function Records({
  records,
  locale,
  date,
}: Readonly<{ records: readonly ExerciseProgressRecord[]; locale: string; date: Intl.DateTimeFormat }>) {
  const value = (record: ExerciseProgressRecord) =>
    record.kind === 'max_reps' ? m.progress_reps({ reps: record.value }) : formatKg(record.value, locale);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-label font-semibold">{m.progress_records()}</h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {records.map((record) => (
          <div key={record.kind} data-record={record.kind} className="flex flex-col gap-1">
            <dt className="text-small text-muted">{recordName[record.kind]()}</dt>
            <dd className="font-headline text-lead font-bold tabular-nums">{value(record)}</dd>
            <dd className="text-small">
              <Link to="/strength/workouts/$workoutId" params={{ workoutId: record.workoutId }} className="underline">
                {date.format(new Date(record.achievedAt))}
              </Link>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface ChartProps {
  readonly date: Intl.DateTimeFormat;
  readonly progress: ExerciseProgress;
  readonly metric: ProgressMetric;
  readonly title: string;
  readonly format: (value: number) => string;
}

/** The 1RM as a line with dots, the volume as bars; both with a screen-reader list of the values. */
function Chart({ progress, metric, title, format, date }: ChartProps) {
  const chart = progressChart(progress.sessions, metric, BOX);
  const first = chart.points[0];
  const last = chart.points.at(-1);
  if (first === undefined || last === undefined) return null;

  const day = (startedAt: string) => date.format(new Date(startedAt));
  // One session: one centred date under its point, not the same date at both axis ends.
  const single = chart.points.length === 1;
  const ariaLabel = single
    ? m.progress_chart_aria_single({ title, date: day(first.session.startedAt), value: format(first.value) })
    : m.progress_chart_aria({
        title,
        count: chart.points.length,
        from: day(first.session.startedAt),
        to: day(last.session.startedAt),
        latest: format(last.value),
        best: format(Math.max(...chart.points.map((p) => p.value))),
      });
  const ticks = single
    ? [{ value: 0, label: day(first.session.startedAt), anchor: 'middle' as const }]
    : [
        { value: 0, label: day(first.session.startedAt), anchor: 'start' as const },
        { value: chart.points.length - 1, label: day(last.session.startedAt), anchor: 'end' as const },
      ];
  const color = 'var(--enduva-color-secondary)';
  const common = { ariaLabel, formatYTick: format, yTicks: [chart.max, chart.max / 2], margins: { ...BOX, left: 76 } };
  return (
    <figure className="flex flex-col gap-2" data-chart={metric}>
      <figcaption className="text-label font-semibold">{title}</figcaption>
      {metric === 'volumeKg' ? (
        <InteractiveBarChart
          {...common}
          seriesLabel={title}
          color={color}
          height={180}
          maxValue={chart.max}
          bars={chart.points.map((p) => ({
            key: p.session.workoutId,
            label: day(p.session.startedAt),
            value: p.value,
            formattedValue: format(p.value),
          }))}
          xTicks={ticks.map((t) => ({ ...t, xRatio: single ? 0.5 : t.value / (chart.points.length - 1) }))}
        />
      ) : (
        <InteractiveLineChart
          {...common}
          series={[
            {
              id: metric,
              label: title,
              color,
              points: chart.points.map((p, x) => ({ x, y: p.value })),
              showPoints: true,
              formatValue: format,
            },
          ]}
          xDomain={[0, chart.points.length - 1]}
          yDomain={[0, chart.max]}
          xTicks={ticks}
          formatTooltipHeading={(x) => day(chart.points[x]!.session.startedAt)}
        />
      )}
      <ul className="sr-only">
        {chart.points.map((p) => (
          <li key={p.session.workoutId}>
            {m.progress_point({ date: day(p.session.startedAt), value: format(p.value) })}
          </li>
        ))}
      </ul>
    </figure>
  );
}
