import type { PlannedSession } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useState, useSyncExternalStore } from 'react';
import type { ActivitySport } from '../activities/model';
import { box, LoadError, sportIcon, sportName, useAccountGuard } from '../activities/ui';
import { controlClass, secondaryButton, useHydrated } from '../components/form';
import { Icon, type IconName } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { subscribeToToday } from '../components/Today';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { updatePlanSession } from '../plan/plan.functions';
import { planWeekQuery } from '../plan/queries';
import { addDays, dayLabel, isDay, localToday, mondayOf, weekDays } from '../plan/week';
import { leaveOnSessionError, settle } from '../strength/queries';

export interface PlanSearch {
  /** Any day of the week to show; the current week without one. */
  readonly week?: string;
}

/** The plan calendar (task 4.3): the planned sessions of the active plans by week, to move or skip. Signed in only. */
export const Route = createFileRoute('/plan')({
  validateSearch: (search: Record<string, unknown>): PlanSearch => {
    const week = search['week'];
    return isDay(week) ? { week: mondayOf(week) } : {};
  },
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  head: () => ({ meta: [{ title: `${m.plan_title()} · ${m.meta_title()}` }] }),
  component: PlanPage,
});

// Today only exists in the browser (the server's day could be another); null while rendering on the server.
const useToday = () => useSyncExternalStore(subscribeToToday, localToday, () => null);

function PlanPage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const today = useToday();
  const monday = search.week ?? (today === null ? null : mondayOf(today));
  return (
    <>
      <PageHeader id="plan-title" title={m.plan_title()} subtitle={m.plan_subtitle()} />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {monday === null ? (
          <p className="text-muted">{m.plan_loading()}</p>
        ) : (
          <Week userId={userId} monday={monday} today={today} />
        )}
      </div>
    </>
  );
}

function Week({ userId, monday, today }: Readonly<{ userId: string; monday: string; today: string | null }>) {
  const query = useQuery(planWeekQuery(userId, monday));
  useAccountGuard([query.data], '/plan');
  const week = typeof query.data === 'object' ? query.data : null;
  const locale = getLocale();
  const range = `${dayLabel(monday, locale, { day: 'numeric', month: 'short' })} – ${dayLabel(addDays(monday, 6), locale, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return (
    <>
      <nav aria-label={m.plan_week_nav()} className="flex flex-wrap items-center gap-2">
        <Link
          to="/plan"
          search={{ week: addDays(monday, -7) }}
          aria-label={m.plan_week_previous()}
          className={`${secondaryButton} size-11 p-0`}
        >
          <Icon name="chevronLeft" />
        </Link>
        <Link
          to="/plan"
          search={{ week: addDays(monday, 7) }}
          aria-label={m.plan_week_next()}
          className={`${secondaryButton} size-11 p-0`}
        >
          <Icon name="chevronRight" />
        </Link>
        <h2 className="text-lead font-bold" aria-live="polite">
          {range}
        </h2>
        {today !== null && mondayOf(today) !== monday && (
          <Link to="/plan" search={{}} className={`${secondaryButton} ml-auto min-h-11`}>
            {m.plan_week_current()}
          </Link>
        )}
      </nav>
      {query.isError && <LoadError onRetry={() => void query.refetch()} message={m.plan_error()} />}
      {query.isPending && <p className="text-muted">{m.plan_loading()}</p>}
      {week !== null &&
        (!week.hasPlan && week.sessions.length === 0 ? (
          <div className={`${box} flex flex-col gap-1 p-4`}>
            <p className="font-semibold">{m.plan_empty_title()}</p>
            <p className="text-muted">{m.plan_empty_body()}</p>
          </div>
        ) : (
          <ol className="flex flex-col gap-4">
            {weekDays(monday).map((day) => (
              <Day
                key={day}
                userId={userId}
                day={day}
                today={day === today}
                sessions={week.sessions.filter((s) => s.date === day)}
              />
            ))}
          </ol>
        ))}
    </>
  );
}

function Day({
  userId,
  day,
  today,
  sessions,
}: Readonly<{ userId: string; day: string; today: boolean; sessions: PlannedSession[] }>) {
  const label = dayLabel(day, getLocale(), { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <li aria-label={label} className={`${box} flex flex-col`}>
      <div className="flex items-center gap-2 border-b border-border px-4 py-2">
        <h3 className="font-bold">{label}</h3>
        {today && (
          <span className="rounded-pill bg-primary-container px-2 text-caption leading-5 font-semibold text-on-primary-container">
            {m.plan_today()}
          </span>
        )}
      </div>
      {sessions.length === 0 ? (
        <p className="px-4 py-3 text-small text-muted">{m.plan_day_empty()}</p>
      ) : (
        <ul className="divide-y divide-border">
          {sessions.map((session) => (
            <Session key={session.id} userId={userId} session={session} />
          ))}
        </ul>
      )}
    </li>
  );
}

const isSport = (sport: string | null): sport is ActivitySport => sport !== null && sport in sportName;

/** The session's name: its title, else its sport or kind. */
function sessionName(session: PlannedSession): string {
  if (session.title !== null) return session.title;
  if (session.kind === 'endurance' && isSport(session.sport)) return sportName[session.sport]();
  if (session.kind === 'strength') return m.plan_kind_strength();
  if (session.kind === 'rest') return m.plan_kind_rest();
  return m.plan_kind_other();
}

function sessionIcon(session: PlannedSession): IconName {
  if (session.kind === 'endurance' && isSport(session.sport)) return sportIcon[session.sport];
  if (session.kind === 'strength') return 'fitnessCenter';
  return 'calendarMonth';
}

/** "45 min · 10 km" from the session's targets; empty without any. */
function targetLine(session: PlannedSession): string {
  const { durationS, distanceM } = session.targets;
  const parts: string[] = [];
  if (durationS !== null) parts.push(m.plan_target_minutes({ minutes: String(Math.round(durationS / 60)) }));
  if (distanceM !== null)
    parts.push(
      m.plan_target_km({
        km: new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 }).format(distanceM / 1000),
      }),
    );
  return parts.join(' · ');
}

function StatusPill({ session }: Readonly<{ session: PlannedSession }>) {
  const pill = 'rounded-pill px-2 text-caption leading-5 font-semibold';
  if (session.status === 'done')
    return <span className={`${pill} bg-primary-container text-on-primary-container`}>{m.plan_status_done()}</span>;
  if (session.status === 'skipped')
    return <span className={`${pill} bg-surface-strong text-muted`}>{m.plan_status_skipped()}</span>;
  if (session.status === 'moved' && session.originalDate !== null)
    return (
      <span className={`${pill} bg-surface-muted text-muted`}>
        {m.plan_status_moved({ date: dayLabel(session.originalDate, getLocale(), { day: 'numeric', month: 'short' }) })}
      </span>
    );
  return null;
}

type Change = { date: string } | { status: 'planned' | 'skipped' };

function Session({ userId, session }: Readonly<{ userId: string; session: PlannedSession }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [moveTo, setMoveTo] = useState(session.date);
  const name = sessionName(session);
  const open = session.status === 'planned' || session.status === 'moved';
  const targets = targetLine(session);

  async function change(body: Change) {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      const result = await settle(updatePlanSession({ data: { userId, id: session.id, change: body } }));
      if (!result.ok && leaveOnSessionError(result.error, '/plan')) return;
      setFailed(!result.ok);
      await queryClient.invalidateQueries({ queryKey: ['plan', userId] });
    } finally {
      setPending(false);
    }
  }

  return (
    <li aria-label={name} className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-center gap-3">
        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-surface-muted text-primary">
          <Icon name={sessionIcon(session)} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className={`truncate font-semibold ${session.status === 'skipped' ? 'text-muted line-through' : ''}`}>
            {name}
          </span>
          {targets !== '' && <span className="text-small text-muted">{targets}</span>}
        </div>
        <StatusPill session={session} />
      </div>
      {open && (
        <div className="flex flex-wrap items-end gap-2">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (isDay(moveTo) && moveTo !== session.date) void change({ date: moveTo });
            }}
          >
            <label className="flex flex-col gap-1 text-small font-semibold">
              {m.plan_move_to()}
              <input
                type="date"
                required
                value={moveTo}
                onChange={(event) => setMoveTo(event.currentTarget.value)}
                className={controlClass}
              />
            </label>
            <button
              type="submit"
              className={`${secondaryButton} h-11`}
              disabled={!hydrated || pending || moveTo === session.date}
            >
              {m.plan_move()}
            </button>
          </form>
          <button
            type="button"
            className={`${secondaryButton} h-11`}
            disabled={!hydrated || pending}
            onClick={() => void change({ status: 'skipped' })}
          >
            {m.plan_skip()}
          </button>
        </div>
      )}
      {session.status === 'skipped' && (
        <div>
          <button
            type="button"
            className={`${secondaryButton} h-11`}
            disabled={!hydrated || pending}
            onClick={() => void change({ status: 'planned' })}
          >
            {m.plan_unskip()}
          </button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-danger">
          {m.plan_save_error()}
        </p>
      )}
    </li>
  );
}
