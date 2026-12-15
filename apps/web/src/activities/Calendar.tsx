import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { formatClock, formatDistance } from './format';
import { type ActivityRow, byDay } from './model';
import { activityRangeQuery } from './queries';
import type { EnduranceSearch } from './search';
import { addDays, addMonths, type Day, dayDate, daysBetween, firstDay, monthOf, startOfDay, weekStart } from './time';
import { activityTypeName, box, LoadError, useAccountGuard } from './ui';

const navButton =
  'inline-flex size-11 items-center justify-center rounded-md border border-border text-muted hover:bg-surface-muted hover:text-text';

/**
 * The design's month calendar ("Trainingskalender"): Monday-first weeks, each day with its activities. A day with
 * activities is a button that lists them in full under the calendar, which phones need: there the cells only have room
 * for a bar per activity. Strength sessions, which the design also shows, come in Phase 2.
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
  const [chosen, setChosen] = useState<Day>();
  const chosenActivities = chosen !== undefined && monthOf(chosen) === month ? (days.get(chosen) ?? []) : [];
  const label = (a: ActivityRow) =>
    `${a.distanceM === null ? formatClock(a.durationS) : formatDistance(a.distanceM, locale, a.sport)} ${activityTypeName(a.sport, a.subType)}`;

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
                    <DayContent
                      isToday={isToday}
                      day={Number(day.slice(8))}
                      date={utc({ day: 'numeric', month: 'long' }).format(dayDate(day))}
                      labels={activities.map((a) => ({ id: a.id, text: label(a) }))}
                      pressed={chosen === day}
                      onPress={() => setChosen(chosen === day ? undefined : day)}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Always there, so the day buttons' `aria-controls` names it; announced when a day is chosen. */}
      <div id="calendar-day" aria-live="polite">
        {chosenActivities.length > 0 && (
          <section aria-labelledby="calendar-day-title" className="flex flex-col gap-2">
            <h3 id="calendar-day-title" className="text-label font-semibold">
              {utc({ weekday: 'long', day: 'numeric', month: 'long' }).format(dayDate(chosen!))}
            </h3>
            <ul className="flex flex-col gap-1">
              {chosenActivities.map((a) => (
                <li key={a.id} className="text-body-md">
                  <Link
                    to="/endurance/$activityId"
                    params={{ activityId: a.id }}
                    className="inline-flex flex-wrap gap-x-2 rounded-sm hover:text-primary hover:underline"
                  >
                    <span className="font-semibold tabular-nums">{label(a)}</span>
                    <span className="text-muted tabular-nums">{formatClock(a.durationS)}</span>
                    {a.title !== null && <span className="min-w-0 break-words text-muted">{a.title}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}

/**
 * A day's number and its activities. With activities it is a toggle button that shows them under the calendar; its
 * name is the date and the activities, so a screen reader hears them also where the cell shows only bars.
 */
function DayContent({
  isToday,
  day,
  date,
  labels,
  pressed,
  onPress,
}: Readonly<{
  isToday: boolean;
  day: number;
  date: string;
  labels: { id: string; text: string }[];
  pressed: boolean;
  onPress: () => void;
}>) {
  const content = (
    <>
      <span className={`text-caption font-semibold tabular-nums ${isToday ? 'text-primary' : 'text-muted'}`}>
        <span aria-hidden="true">{day}</span>
        <span className="sr-only">{date}</span>
        {isToday && <span className="max-sm:sr-only"> · {m.calendar_today()}</span>}
      </span>
      {labels.map(({ id, text }) => (
        <span
          key={id}
          className="block rounded-sm bg-primary px-1 text-caption leading-5 font-semibold break-words text-on-primary max-sm:h-2 max-sm:overflow-hidden"
        >
          <span className="max-sm:sr-only">{text}</span>
        </span>
      ))}
    </>
  );
  if (labels.length === 0) return <div className="flex flex-col gap-1">{content}</div>;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-controls="calendar-day"
      onClick={onPress}
      className={`flex min-h-16 w-full flex-col gap-1 rounded-sm text-left ${pressed ? 'outline-2 outline-primary' : ''}`}
    >
      {content}
    </button>
  );
}
