import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formatClock, formatDistance } from './format';
import { byDay } from './model';
import { activityRangeQuery } from './queries';
import type { EnduranceSearch } from './search';
import { addDays, addMonths, type Day, dayDate, daysBetween, firstDay, monthOf, startOfDay, weekStart } from './time';
import { box, LoadError, sportName, useAccountGuard } from './ui';

const navButton =
  'inline-flex size-11 items-center justify-center rounded-md border border-border text-muted hover:bg-surface-muted hover:text-text';

/**
 * The design's month calendar ("Trainingskalender"): Monday-first weeks, each day with its activities. Strength
 * sessions, which the design also shows, come in Phase 2.
 */
export function Calendar({
  userId,
  timeZone,
  today,
  search,
}: Readonly<{ userId: string; timeZone: string; today: Day; search: EnduranceSearch }>) {
  const month = search.month ?? monthOf(today);
  const first = firstDay(month);
  const next = firstDay(addMonths(month, 1));
  const query = useQuery(
    activityRangeQuery(userId, {
      sport: search.sport,
      from: startOfDay(first, timeZone).toISOString(),
      to: startOfDay(next, timeZone).toISOString(),
    }),
  );
  useAccountGuard([query.data]);
  const days = byDay(Array.isArray(query.data) ? query.data : [], timeZone);
  const grid = daysBetween(weekStart(first), addDays(weekStart(addDays(next, -1)), 7));
  const weeks = Array.from({ length: grid.length / 7 }, (_, i) => grid.slice(i * 7, i * 7 + 7));
  const locale = getLocale();
  const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options });
  const title = utc({ month: 'long', year: 'numeric' }).format(dayDate(first));
  const step = (months: number) => ({ ...search, month: addMonths(month, months) });

  return (
    <section
      aria-labelledby="calendar-title"
      aria-busy={query.isPending}
      className={`${box} flex flex-col gap-4 p-4 lg:p-6`}
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id="calendar-title" className="text-lead">
          {title}
        </h2>
        <div className="flex gap-2">
          <Link from="/endurance" to="." search={step(-1)} aria-label={m.calendar_previous()} className={navButton}>
            <Icon name="chevronLeft" />
          </Link>
          <Link from="/endurance" to="." search={step(1)} aria-label={m.calendar_next()} className={navButton}>
            <Icon name="chevronRight" />
          </Link>
        </div>
      </div>
      {query.isError && <LoadError onRetry={() => void query.refetch()} />}
      {query.isPending && (
        <p role="status" className="sr-only">
          {m.endurance_loading()}
        </p>
      )}
      <table aria-labelledby="calendar-title" className="w-full table-fixed border-separate border-spacing-1">
        <thead>
          <tr>
            {weeks[0]!.map((day) => (
              <th key={day} scope="col" className="py-1 text-caption font-semibold text-muted">
                <abbr title={utc({ weekday: 'long' }).format(dayDate(day))} className="no-underline">
                  {utc({ weekday: 'short' }).format(dayDate(day))}
                </abbr>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const inMonth = monthOf(day) === month;
                const isToday = day === today;
                const activities = inMonth ? (days.get(day) ?? []) : [];
                return (
                  <td
                    key={day}
                    aria-current={isToday ? 'date' : undefined}
                    className={`h-20 rounded-md border p-1 align-top ${isToday ? 'border-primary bg-surface' : 'border-border bg-surface-muted'} ${inMonth ? '' : 'opacity-50'}`}
                  >
                    <div className="flex flex-col gap-1">
                      <span
                        className={`text-caption font-semibold tabular-nums ${isToday ? 'text-primary' : 'text-muted'}`}
                      >
                        <span aria-hidden="true">{Number(day.slice(8))}</span>
                        <span className="sr-only">{utc({ day: 'numeric', month: 'long' }).format(dayDate(day))}</span>
                        {isToday && <span className="max-sm:sr-only"> · {m.calendar_today()}</span>}
                      </span>
                      {activities.length > 0 && (
                        <ul className="flex flex-col gap-1">
                          {activities.map((a) => (
                            <li
                              key={a.id}
                              className="rounded-sm bg-primary px-1 text-caption leading-5 font-semibold break-words text-on-primary max-sm:h-2 max-sm:overflow-hidden"
                            >
                              <span className="max-sm:sr-only">
                                {a.distanceM === null
                                  ? formatClock(a.durationS)
                                  : formatDistance(a.distanceM, locale, a.sport)}{' '}
                                {sportName[a.sport]()}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
