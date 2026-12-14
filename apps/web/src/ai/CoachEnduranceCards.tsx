import type { CoachActivityCard, CoachPlanCard, CoachPlanSession } from '@enduva/api-client';
import { formatClock, formatDistance, formatHours, formatSpeedForSport } from '../activities/format';
import type { ActivitySport } from '../activities/model';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { sessionIcon, sessionName, targetLine } from '../plan/session';
import { dayLabel } from '../plan/week';
import { sessionState } from './coach';

// The overviews of the coach's plan and activity cards (#86 phase 3).

/** Rows a card shows; the rest is a count. */
const MAX_ROWS = 16;

const shortDay = (day: string) => dayLabel(day, getLocale(), { day: 'numeric', month: 'short' });

const More = ({ count }: Readonly<{ count: number }>) =>
  count > 0 ? <p className="text-small text-muted">{m.coach_card_more({ count })}</p> : null;

/** Sessions by day: the weekday, what is planned and its main target, and what became of it. */
export function SessionRows({ sessions }: Readonly<{ sessions: readonly CoachPlanSession[] }>) {
  return (
    <>
      <ul className="flex flex-col gap-2 text-small">
        {sessions.slice(0, MAX_ROWS).map((session) => {
          const gone = session.change === 'removed' || session.status === 'skipped';
          const target = targetLine(session);
          const state = sessionState(session);
          return (
            <li key={session.sessionId} className="flex items-center gap-3">
              <span className="w-14 shrink-0 text-caption leading-4 text-muted">
                <span className="block font-semibold text-text">
                  {dayLabel(session.date, getLocale(), { weekday: 'short' })}
                </span>
                {shortDay(session.date)}
              </span>
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface-muted text-primary">
                <Icon name={sessionIcon(session)} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={`font-semibold ${gone ? 'text-muted line-through' : ''}`}>{sessionName(session)}</span>
                {target !== '' && <span className="text-muted">{target}</span>}
              </span>
              {state !== null && (
                <span className="shrink-0 rounded-pill bg-surface-muted px-2 text-caption leading-5 font-semibold text-muted">
                  {state}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <More count={sessions.length - MAX_ROWS} />
    </>
  );
}

/** A plan: its dates and size, and its sessions by day or, for a longer one, its weeks. */
export function PlanOverview({ plan }: Readonly<{ plan: CoachPlanCard }>) {
  const locale = getLocale();
  return (
    <>
      <p className="text-small">
        {[
          `${shortDay(plan.startDate)} – ${dayLabel(plan.endDate, locale, { day: 'numeric', month: 'short', year: 'numeric' })}`,
          m.coach_card_sessions({ count: plan.sessionCount }),
          ...(plan.status === 'archived' ? [m.coach_card_plan_archived()] : []),
          ...(plan.status === 'completed' ? [m.coach_card_plan_completed()] : []),
        ].join(' · ')}
      </p>
      {plan.sessions.length > 0 ? (
        <SessionRows sessions={plan.sessions} />
      ) : (
        <>
          <ul className="flex flex-col gap-1 text-small">
            {plan.weeks.slice(0, MAX_ROWS).map((week) => (
              <li key={week.startDate} className="flex justify-between gap-4">
                <span>{m.coach_card_week_from({ date: shortDay(week.startDate) })}</span>
                <span className="shrink-0 text-muted tabular-nums">
                  {m.coach_card_sessions({ count: week.sessions })}
                  {week.durationS > 0 && ` · ${formatHours(week.durationS, locale)}`}
                </span>
              </li>
            ))}
          </ul>
          <More count={plan.weeks.length - MAX_ROWS} />
        </>
      )}
    </>
  );
}

/** An activity's distance, time, pace (a ride: speed) and RPE in a line. */
export function ActivityOverview({ activity }: Readonly<{ activity: CoachActivityCard }>) {
  const locale = getLocale();
  const sport = activity.sport as ActivitySport;
  const pace = activity.speedMps === null ? null : formatSpeedForSport(activity.speedMps, sport, locale);
  return (
    <p className="flex items-center gap-2 text-small">
      <span className="text-primary">
        <Icon name={sessionIcon({ kind: 'endurance', sport, title: null })} />
      </span>
      <span>
        {[
          ...(activity.distanceM === null ? [] : [formatDistance(activity.distanceM, locale, sport)]),
          formatClock(activity.durationS),
          ...(pace === null ? [] : [pace]),
          ...(activity.rpe === null ? [] : [m.coach_card_rpe({ value: activity.rpe })]),
        ].join(' · ')}
      </span>
    </p>
  );
}
