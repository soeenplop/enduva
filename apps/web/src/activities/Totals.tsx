import { useQuery } from '@tanstack/react-query';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formatDistance, formatElevation, formatHours } from './format';
import { type Totals as Sums, totals } from './model';
import { activityRangeQuery } from './queries';
import { addDays, addMonths, type Day, firstDay, isoWeekOf, monthOf, startOfDay, weekStart } from './time';
import { box, LoadError, useAccountGuard } from './ui';

/**
 * The design's weekly and monthly totals (current ISO week, current month, all sports). The design's fourth card,
 * training load (CTL/ATL/TSB), comes with task 1.12c; until then the fourth card counts the activities.
 */
export function WeekTotals({ userId, timeZone, today }: Readonly<{ userId: string; timeZone: string; today: Day }>) {
  const week = weekStart(today);
  const weekEnd = addDays(week, 7);
  const month = firstDay(monthOf(today));
  const monthEnd = firstDay(addMonths(monthOf(today), 1));
  // One read covers both: the week may start in the previous month or end in the next.
  const from = week < month ? week : month;
  const to = weekEnd > monthEnd ? weekEnd : monthEnd;
  const query = useQuery(
    activityRangeQuery(userId, {
      from: startOfDay(from, timeZone).toISOString(),
      to: startOfDay(to, timeZone).toISOString(),
    }),
  );
  useAccountGuard([query.data]);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  const rows = Array.isArray(query.data) ? query.data : undefined;
  const sums = rows && { week: totals(rows, week, weekEnd, timeZone), month: totals(rows, month, monthEnd, timeZone) };
  const locale = getLocale();
  const weekNo = String(isoWeekOf(today));
  const cards: { label: string; value: (t: Sums) => string; primary?: boolean }[] = [
    {
      label: m.totals_distance({ week: weekNo }),
      value: (t) => formatDistance(t.distanceM, locale),
      primary: true,
    },
    { label: m.totals_time({ week: weekNo }), value: (t) => formatHours(t.durationS, locale) },
    { label: m.totals_elevation({ week: weekNo }), value: (t) => formatElevation(t.elevationGainM, locale) },
    { label: m.totals_count({ week: weekNo }), value: (t) => new Intl.NumberFormat(locale).format(t.count) },
  ];
  return (
    <section aria-labelledby="totals-title" aria-busy={sums === undefined}>
      <h2 id="totals-title" className="sr-only">
        {m.totals_label()}
      </h2>
      <dl className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(({ label, value, primary }) => (
          <div key={label} className={`${box} flex flex-col justify-between gap-1 p-4`}>
            <dt className="text-small text-muted">{label}</dt>
            <dd className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className={`font-headline text-metric font-bold tabular-nums ${primary ? 'text-primary' : ''}`}>
                {sums === undefined ? '—' : value(sums.week)}
              </span>
              {sums !== undefined && (
                <span className="text-small text-muted tabular-nums">
                  {m.totals_month({ value: value(sums.month) })}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
