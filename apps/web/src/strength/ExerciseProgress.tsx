import type { ExerciseProgress, ExerciseProgressRecord, StrengthRecordKind } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { LoadError, useAccountGuard } from '../activities/ui';
import { card } from '../components/form';
import { ConsentRequired } from '../consent/ConsentRequired';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type Box, type ProgressMetric, progressChart } from './progress';
import { exerciseProgressQuery } from './queries';
import { formatKg } from './workout-summary';

const BOX: Box = { width: 640, height: 180, left: 60, right: 16, top: 10, bottom: 24 };
const axisLabel = { fontSize: 11, fill: 'var(--enduva-color-muted)' } as const;

const recordName: Record<StrengthRecordKind, () => string> = {
  max_weight: m.progress_record_max_weight,
  est_1rm: m.progress_record_est_1rm,
  max_volume_set: m.progress_record_max_volume_set,
  max_reps: m.progress_record_max_reps,
};

/** Dates in UTC, so the server render and the browser agree. */
const dateFormat = (locale: string) =>
  new Intl.DateTimeFormat(locale, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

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
  if (progress.sessions.length === 0)
    return <p className="rounded-md border border-border bg-surface-muted p-4 text-muted">{m.progress_empty()}</p>;
  const kg = (value: number) => formatKg(value, locale);
  return (
    <>
      <Records records={progress.records} locale={locale} />
      <Chart progress={progress} metric="estOneRepMaxKg" title={m.progress_one_rep_max()} format={kg} />
      <Chart progress={progress} metric="volumeKg" title={m.progress_volume()} format={kg} />
      <p className="text-small text-muted">{m.progress_methods()}</p>
    </>
  );
}

function Records({ records, locale }: Readonly<{ records: readonly ExerciseProgressRecord[]; locale: string }>) {
  const date = dateFormat(locale);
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
  readonly progress: ExerciseProgress;
  readonly metric: ProgressMetric;
  readonly title: string;
  readonly format: (value: number) => string;
}

/** The 1RM as a line with dots, the volume as bars; both with a screen-reader list of the values. */
function Chart({ progress, metric, title, format }: ChartProps) {
  const chart = progressChart(progress.sessions, metric, BOX);
  const first = chart.points[0];
  const last = chart.points.at(-1);
  if (first === undefined || last === undefined) return null;
  const date = dateFormat(getLocale());
  const day = (startedAt: string) => date.format(new Date(startedAt));
  // One session: one centred date under its point, not the same date at both axis ends.
  const single = chart.points.length === 1;
  const barWidth = Math.round(Math.min(24, (BOX.width - BOX.left - BOX.right) / chart.points.length) * 0.7);
  return (
    <figure className="flex flex-col gap-2" data-chart={metric}>
      <figcaption className="text-label font-semibold">{title}</figcaption>
      <svg
        viewBox={`0 0 ${BOX.width} ${BOX.height}`}
        role="img"
        aria-label={
          single
            ? m.progress_chart_aria_single({ title, date: day(first.session.startedAt), value: format(first.value) })
            : m.progress_chart_aria({
                title,
                count: chart.points.length,
                from: day(first.session.startedAt),
                to: day(last.session.startedAt),
                latest: format(last.value),
                best: format(Math.max(...chart.points.map((p) => p.value))),
              })
        }
        className="h-44 w-full"
      >
        {[chart.max, chart.max / 2].map((tick) => {
          const y = BOX.top + ((chart.max - tick) / chart.max) * (chart.baseY - BOX.top);
          return (
            <g key={tick}>
              <line
                x1={BOX.left}
                x2={BOX.width - BOX.right}
                y1={y}
                y2={y}
                stroke="var(--enduva-color-border)"
                strokeDasharray="3 3"
              />
              <text x={BOX.left - 6} y={y + 4} textAnchor="end" {...axisLabel}>
                {format(tick)}
              </text>
            </g>
          );
        })}
        <line
          x1={BOX.left}
          x2={BOX.width - BOX.right}
          y1={chart.baseY}
          y2={chart.baseY}
          stroke="var(--enduva-color-border)"
        />
        {metric === 'volumeKg' ? (
          chart.points.map((p) => (
            <rect
              key={p.session.workoutId}
              x={p.x - barWidth / 2}
              y={p.y}
              width={barWidth}
              height={chart.baseY - p.y}
              rx="2"
              fill="var(--enduva-color-secondary)"
            />
          ))
        ) : (
          <>
            <path
              d={chart.path}
              fill="none"
              stroke="var(--enduva-color-secondary)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            {chart.points.map((p) => (
              <circle key={p.session.workoutId} cx={p.x} cy={p.y} r="3.5" fill="var(--enduva-color-secondary)" />
            ))}
          </>
        )}
        {single ? (
          <text x={first.x} y={BOX.height - 6} textAnchor="middle" {...axisLabel}>
            {day(first.session.startedAt)}
          </text>
        ) : (
          <>
            <text x={BOX.left} y={BOX.height - 6} {...axisLabel}>
              {day(first.session.startedAt)}
            </text>
            <text x={BOX.width - BOX.right} y={BOX.height - 6} textAnchor="end" {...axisLabel}>
              {day(last.session.startedAt)}
            </text>
          </>
        )}
      </svg>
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
