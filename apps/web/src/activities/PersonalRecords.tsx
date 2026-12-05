import type { ActivitySport, PersonalRecord, PersonalRecordCategory } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formatClock, formatDistance, formatElevation, formatSegmentPace } from './format';
import { personalRecordsQuery } from './queries';
import { box, LoadError, sportName, useAccountGuard } from './ui';

const categoryLabel: Record<PersonalRecordCategory, () => string> = {
  best_1k: m.records_category_best_1k,
  best_5k: m.records_category_best_5k,
  best_10k: m.records_category_best_10k,
  best_half_marathon: m.records_category_best_half_marathon,
  best_marathon: m.records_category_best_marathon,
  best_20k: m.records_category_best_20k,
  best_40k: m.records_category_best_40k,
  best_400m: m.records_category_best_400m,
  best_1000m: m.records_category_best_1000m,
  longest_distance: m.records_category_longest_distance,
  longest_duration: m.records_category_longest_duration,
  highest_elevation_gain: m.records_category_highest_elevation_gain,
};

/** Formats a personal record's primary value in metric units for the active locale. */
export function formatRecordValue(record: PersonalRecord, locale: string): string {
  if (record.unit === 'seconds') return formatClock(record.value);
  if (record.category === 'highest_elevation_gain') return `+${formatElevation(record.value, locale)}`;
  return formatDistance(record.value, locale, record.sport);
}

/** Formats the date a record was achieved in the user's profile time zone. */
function formatRecordDate(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(iso));
}

export type RecordLinkRenderer = (props: {
  readonly activityId: string;
  readonly ariaLabel: string;
  readonly className: string;
  readonly children: ReactNode;
}) => ReactNode;

const defaultLinkRenderer: RecordLinkRenderer = ({ activityId, ariaLabel, className, children }) => (
  <Link to="/endurance/$activityId" params={{ activityId }} aria-label={ariaLabel} className={className}>
    {children}
  </Link>
);

/**
 * Presentational Personal Records panel (task 1.11): optional sport filter pills when multiple sports have records,
 * responsive grid of record cards linking straight to `/endurance/$activityId`, and a clean empty state.
 */
export function PersonalRecordsPanel({
  records,
  timeZone,
  renderLink = defaultLinkRenderer,
}: Readonly<{
  records: readonly PersonalRecord[];
  timeZone: string;
  renderLink?: RecordLinkRenderer | undefined;
}>) {
  const locale = getLocale();
  const sports = [...new Set(records.map((r) => r.sport))];
  const [selectedSport, setSelectedSport] = useState<ActivitySport | 'all'>('all');
  const activeSport = selectedSport !== 'all' && sports.includes(selectedSport) ? selectedSport : 'all';
  const visible = activeSport === 'all' ? records : records.filter((r) => r.sport === activeSport);

  if (records.length === 0) {
    return <p className="text-body-md text-muted">{m.records_empty()}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      {sports.length > 1 && (
        <div role="group" aria-label={m.records_sport_filter()} className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={activeSport === 'all'}
            onClick={() => setSelectedSport('all')}
            className="min-h-10 rounded-md border border-border px-3 text-label font-semibold aria-pressed:bg-primary aria-pressed:text-on-primary"
          >
            {m.records_sport_all()}
          </button>
          {sports.map((sport) => (
            <button
              key={sport}
              type="button"
              aria-pressed={activeSport === sport}
              onClick={() => setSelectedSport(sport)}
              className="min-h-10 rounded-md border border-border px-3 text-label font-semibold aria-pressed:bg-primary aria-pressed:text-on-primary"
            >
              {sportName[sport]()}
            </button>
          ))}
        </div>
      )}

      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visible.map((record) => {
          const paceOrSpeed =
            record.distanceM !== null ? formatSegmentPace(record.distanceM, record.value, record.sport, locale) : null;
          const date = formatRecordDate(record.achievedAt, locale, timeZone);
          const label = categoryLabel[record.category]();
          const sport = sportName[record.sport]();
          const formattedValue = formatRecordValue(record, locale);

          return (
            <li key={`${record.sport}:${record.category}`}>
              {renderLink({
                activityId: record.activityId,
                ariaLabel: `${label} (${sport}): ${formattedValue}`,
                className:
                  'flex h-full flex-col justify-between gap-2 rounded-md border border-border bg-surface-muted p-3 hover:border-primary',
                children: (
                  <>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-caption font-semibold text-muted">{label}</span>
                      {activeSport === 'all' && <span className="text-caption text-muted">{sport}</span>}
                    </div>

                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums">
                      <span className="font-headline text-lead font-bold text-primary">{formattedValue}</span>
                      {paceOrSpeed !== null && <span className="text-small text-muted">{paceOrSpeed}</span>}
                    </div>

                    <p className="truncate text-caption text-muted">
                      {record.activityTitle ? `${record.activityTitle} · ${date}` : date}
                    </p>
                  </>
                ),
              })}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Personal Records section on the endurance page (`/endurance`), backed by `GET /v1/activities/records`. */
export function PersonalRecordsSection({ userId, timeZone }: Readonly<{ userId: string; timeZone: string }>) {
  const query = useQuery(personalRecordsQuery(userId));
  useAccountGuard([query.data]);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const records = Array.isArray(query.data) ? query.data : undefined;

  return (
    <section
      aria-labelledby="records-title"
      aria-busy={records === undefined}
      className={`${box} flex flex-col gap-4 p-4`}
    >
      <h2 id="records-title" className="text-lead">
        {m.records_title()}
      </h2>
      {records !== undefined && <PersonalRecordsPanel records={records} timeZone={timeZone} />}
    </section>
  );
}
