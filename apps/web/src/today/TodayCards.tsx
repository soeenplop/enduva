import type { DailyNutritionTarget, DiaryDay, HevyStatus, PlannedSession, WeeklySummary } from '@enduva/api-client';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { RouteThumbnail } from '../activities/RouteThumbnail';
import { EnergyRing } from '../components/EnergyRing';
import { formatClock, formatDistance, formatStart } from '../activities/format';
import { activityTypeName, SportIcon } from '../activities/ui';
import { eyebrow } from '../components/form';
import { Icon, type IconName } from '../components/icons';
import { hevySyncState } from '../integrations/HevySection';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import type { PlanWeek } from '../plan/plan.functions';
import { sessionName, targetLine } from '../plan/session';
import { formatWorkoutStart } from '../strength/workout-summary';
import { formState, type MomentumDay, type RecentSession, share, todaysSessions } from './model';

// The cards of the daily overview (#674), from data the container has loaded. Each card links to its page and has an
// empty state with a next step where the user has no data yet.

/** A card's data: loaded, still loading, failed, or hidden for want of the health-data consent. */
export type Slot<T> = T | 'loading' | 'error' | 'consent';

/** The overview's cards that load data. */
export type TodayCard = 'week' | 'plan' | 'nutrition' | 'recent';

export interface TodayData {
  /** Today in the browser's time zone, `YYYY-MM-DD`. */
  readonly today: string;
  readonly timeZone: string;
  readonly week: Slot<{ readonly summary: WeeklySummary; readonly momentum: MomentumDay[] }>;
  readonly plan: Slot<PlanWeek>;
  readonly nutrition: Slot<{ readonly day: DiaryDay; readonly target: DailyNutritionTarget | undefined }>;
  readonly recent: Slot<RecentSession[]>;
  /** Loads a failed card again. */
  readonly retry: (card: TodayCard) => void;
}

const cardBox = 'fjord-card rounded-lg border border-border bg-surface p-4 lg:p-6';
const pill =
  'inline-flex items-center gap-1 rounded-pill bg-surface-muted px-2 py-1 text-caption font-semibold text-muted';
const textLink = 'text-small font-semibold text-primary underline';
const ctaLink =
  'inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-label font-semibold hover:bg-surface-muted';
const bar = 'h-2 overflow-hidden rounded-pill bg-surface-strong';

const number = (value: number, digits = 0) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: digits }).format(value);
const signed = (value: number) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(value);

/** What a card shows while its data isn't there: loading, failed (with a retry), or the consent hint. */
export function SlotState({ slot, retry }: Readonly<{ slot: 'loading' | 'error' | 'consent'; retry: () => void }>) {
  if (slot === 'loading')
    return (
      <p role="status" className="text-small text-muted">
        {m.today_loading()}
      </p>
    );
  if (slot === 'error')
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p role="alert" className="text-small text-danger">
          {m.today_error()}
        </p>
        <button type="button" onClick={retry} className={`${textLink} min-h-11`}>
          {m.error_retry()}
        </button>
      </div>
    );
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-muted">
      {m.today_consent()}
      <Link to="/profile" hash="consent-title" className={textLink}>
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}

const isReady = <T,>(slot: Slot<T>): slot is T => slot !== 'loading' && slot !== 'error' && slot !== 'consent';

const dateTime = (iso: string) =>
  new Intl.DateTimeFormat(getLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));

/**
 * The sync state in the header: Hevy's last sync while it is connected, else when the latest Apple Health activity
 * reached the server (`healthImport`), the closest the server knows to an Apple Health sync.
 */
export function SyncPill({
  hevy,
  healthImport,
}: Readonly<{ hevy: HevyStatus | undefined; healthImport: string | undefined }>) {
  if (hevy === undefined || !hevy.connected) {
    if (healthImport === undefined) return null;
    return (
      <Link to="/endurance" className={`${pill} hover:bg-surface-strong`}>
        <span aria-hidden="true" className="size-2 rounded-pill bg-success" />
        {m.today_sync_health({ time: dateTime(healthImport) })}
      </Link>
    );
  }
  const state = hevySyncState(hevy);
  const ok = typeof state === 'object';
  const text = ok
    ? m.today_sync_hevy({ time: dateTime(state.syncedAt) })
    : state === 'importing'
      ? m.today_sync_hevy_importing()
      : m.today_sync_hevy_issue();
  return (
    <Link to="/profile" hash="hevy-title" className={`${pill} hover:bg-surface-strong`}>
      <span
        aria-hidden="true"
        className={`size-2 rounded-pill ${ok || state === 'importing' ? 'bg-success' : 'bg-warning'}`}
      />
      {text}
    </Link>
  );
}

function FormCard({ week, retry }: Readonly<{ week: TodayData['week']; retry: () => void }>) {
  return (
    <article
      aria-labelledby="today-form"
      className={`${cardBox} flex flex-col justify-between gap-4 lg:col-span-5 lg:col-start-8 lg:row-start-1 lg:gap-6`}
    >
      <div className="flex items-start justify-between gap-4">
        <h2 id="today-form" className={`${eyebrow} font-body text-muted`}>
          {m.today_form()}
        </h2>
        <span className="text-primary">
          <Icon name="ecgHeart" size={24} />
        </span>
      </div>
      {isReady(week) ? <FormBody {...week} /> : <SlotState slot={week} retry={retry} />}
      <Link to="/summary" className={`${textLink} self-start`}>
        {m.today_week_link()}
      </Link>
    </article>
  );
}

function FormBody({ summary, momentum }: Readonly<{ summary: WeeklySummary; momentum: MomentumDay[] }>) {
  const { fitness, plan, sessions } = summary.training;
  const trainedDays = momentum.filter((d) => d.trained).length;
  return (
    <>
      {fitness === null ? (
        <div className="flex flex-col gap-2">
          <p className="text-body-md text-muted">{m.today_form_empty()}</p>
          <Link to="/endurance/upload" className={`${ctaLink} self-start`}>
            <Icon name="uploadFile" size={18} />
            {m.today_form_cta()}
          </Link>
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-headline text-metric font-bold text-primary tabular-nums">
              <span className="sr-only">{m.today_form_label()} </span>
              {signed(fitness.tsb)}
            </span>
            <span className={pill}>
              {{ fresh: m.today_form_fresh, balanced: m.today_form_balanced, fatigued: m.today_form_fatigued }[
                formState(fitness.tsb, summary.training.loadModel)
              ]()}
            </span>
          </p>
          <p className="text-body-md text-muted">
            {fitness.ctlChange === null
              ? m.today_form_fitness({ ctl: number(fitness.ctl) })
              : m.today_form_fitness_change({ ctl: number(fitness.ctl), change: signed(fitness.ctlChange) })}
          </p>
        </div>
      )}
      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <p className="flex items-center justify-between gap-2">
          <span className="text-label font-semibold">{m.today_momentum()}</span>
          <span className="text-small font-semibold text-primary">
            {plan === null
              ? m.today_goal_sessions({ count: String(sessions) })
              : m.today_goal_plan({ done: String(plan.done), planned: String(plan.planned) })}
          </span>
        </p>
        {plan !== null && plan.planned > 0 && (
          <progress
            className="h-1.5 w-full appearance-none overflow-hidden rounded-full bg-surface-strong [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-surface-strong [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
            max={plan.planned}
            value={Math.min(plan.done, plan.planned)}
            aria-label={m.today_goal_progress({ percent: String(plan.completionPercent) })}
          />
        )}
        <div aria-hidden="true" className="grid grid-cols-7 gap-1">
          {momentum.map((d) => (
            <span
              key={d.day}
              data-trained={d.trained}
              className={`h-2 rounded-sm ${d.trained ? 'bg-primary' : 'bg-surface-strong'} ${d.isToday ? 'outline outline-1 outline-offset-1 outline-primary' : ''} ${d.isFuture ? 'opacity-50' : ''}`}
            />
          ))}
        </div>
        <p className="sr-only">{m.today_momentum_days({ count: String(trainedDays) })}</p>
      </div>
    </>
  );
}

function SessionCard({
  label,
  color,
  icon,
  sessions,
  hasPlan,
  adapted,
  retry,
  extra,
}: Readonly<{
  label: string;
  color: string;
  icon: IconName;
  sessions: Slot<PlannedSession[]>;
  hasPlan: boolean;
  adapted: ReadonlySet<string>;
  retry: () => void;
  extra?: ReactNode;
}>) {
  const photo =
    isReady(sessions) && (sessions.length || icon === 'directionsRun')
      ? icon === 'fitnessCenter'
        ? 'pillar-strength'
        : sessions[0]?.sport === 'ride'
          ? 'pillar-endurance'
          : 'hero-trail-run'
      : null;
  return (
    <article
      className={`${cardBox} flex flex-col justify-between gap-4 lg:col-span-7 ${photo ? 'fjord-session' : ''}`}
      style={
        photo
          ? {
              backgroundImage: `linear-gradient(90deg, #041f23db, #041f2375), linear-gradient(0deg,#041f2380,transparent), url(/fjord/${photo}.webp)`,
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-2">
        <h2 className={`flex items-center justify-between gap-2 ${eyebrow} ${color}`}>
          {label}
          <Icon name={icon} />
        </h2>
        {!isReady(sessions) ? (
          <SlotState slot={sessions} retry={retry} />
        ) : sessions.length === 0 ? (
          <p className="text-small text-muted">{hasPlan ? m.today_session_none() : m.today_no_plan()}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {sessions.map((session) => (
              <li key={session.id} className="flex flex-col gap-1">
                <p className="text-lead">{sessionName(session)}</p>
                {targetLine(session.targets) !== '' && (
                  <p className="text-small text-muted">{targetLine(session.targets)}</p>
                )}
                {(session.status === 'done' || session.status === 'skipped' || adapted.has(session.id)) && (
                  <p className="flex flex-wrap gap-1">
                    {session.status === 'done' && <span className={pill}>{m.plan_status_done()}</span>}
                    {session.status === 'skipped' && <span className={pill}>{m.plan_status_skipped()}</span>}
                    {adapted.has(session.id) && <span className={pill}>{m.today_adapted()}</span>}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="flex flex-wrap items-center gap-3 border-t border-border pt-2">
        {hasPlan || !isReady(sessions) ? (
          <Link to="/plan" className={textLink}>
            {m.today_plan_link()}
          </Link>
        ) : (
          <Link to="/plan/new" className={ctaLink}>
            <Icon name="calendarMonth" size={18} />
            {m.today_plan_cta()}
          </Link>
        )}
        {extra}
      </footer>
    </article>
  );
}

function SessionCards({
  plan,
  today,
  retry,
  children,
}: Readonly<{ children: ReactNode; plan: TodayData['plan']; today: string; retry: () => void }>) {
  const sessions = isReady(plan) ? todaysSessions(plan.sessions, today) : { endurance: plan, strength: plan };
  const adapted = new Set(isReady(plan) ? plan.adaptations.flatMap((a) => a.changes.map((c) => c.sessionId)) : []);
  const hasPlan = isReady(plan) && plan.hasPlan;
  return (
    <>
      <SessionCard
        label={m.today_endurance()}
        color="text-primary"
        icon="directionsRun"
        sessions={sessions.endurance}
        hasPlan={hasPlan}
        adapted={adapted}
        retry={retry}
      />
      {children}
      <SessionCard
        label={m.today_strength()}
        color="text-secondary"
        icon="fitnessCenter"
        sessions={sessions.strength}
        hasPlan={hasPlan}
        adapted={adapted}
        retry={retry}
        extra={
          <Link to="/strength/log" className={textLink}>
            {m.today_strength_log()}
          </Link>
        }
      />
    </>
  );
}

const macros = [
  { key: 'carbohydrate', target: 'carbsG', label: m.today_carbs },
  { key: 'protein', target: 'proteinG', label: m.today_protein },
  { key: 'fat', target: 'fatG', label: m.today_fat },
] as const;

function NutritionCard({ nutrition, retry }: Readonly<{ nutrition: TodayData['nutrition']; retry: () => void }>) {
  const ready = isReady(nutrition);
  const totals = ready ? nutrition.day.totals : undefined;
  const target = ready ? nutrition.target : undefined;
  const empty = ready && nutrition.day.entries.length === 0;
  return (
    <article aria-labelledby="today-nutrition" className={`${cardBox} flex flex-col gap-4 lg:col-span-5`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="today-nutrition" className="flex items-center gap-2 text-lead">
          <Icon name="restaurant" />
          {m.today_nutrition()}
        </h2>
        {totals !== undefined && (
          <p className="flex flex-wrap items-center gap-2">
            {target && <EnergyRing value={totals.energyKcal ?? 0} goal={target.totalKcal} />}
            <span className="font-headline text-lead font-bold text-primary tabular-nums">
              {number(totals.energyKcal ?? 0)}
            </span>
            <span className="text-small font-semibold text-muted">
              {target === undefined ? 'kcal' : m.today_kcal_of({ target: number(target.totalKcal) })}
            </span>
          </p>
        )}
      </div>
      {!ready ? (
        <SlotState slot={nutrition} retry={retry} />
      ) : (
        <>
          {target !== undefined && (
            <ul className="grid grid-cols-1 gap-3 min-[22.5rem]:grid-cols-3 sm:gap-4">
              {macros.map(({ key, target: targetKey, label }) => {
                const value = totals?.[key] ?? 0;
                const goal = target[targetKey];
                return (
                  <li key={key} data-macro={key} className="flex min-w-0 flex-col gap-1">
                    <span className="flex items-center justify-between gap-1 text-caption font-semibold text-muted">
                      <span className="truncate">{label()}</span>
                      <span className="tabular-nums">
                        {m.today_macro_of({ value: number(value), target: number(goal) })}
                      </span>
                    </span>
                    <span aria-hidden="true" className={bar}>
                      <span className="block h-full bg-primary" style={{ width: `${share(value, goal)}%` }} />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {empty && <p className="text-small text-muted">{m.today_nutrition_empty()}</p>}
          {target === undefined && <p className="text-small text-muted">{m.today_nutrition_no_target()}</p>}
        </>
      )}
      <footer className="flex flex-wrap items-center gap-3">
        {empty ? (
          <Link to="/nutrition/add" className={ctaLink}>
            <Icon name="add" size={18} />
            {m.today_nutrition_cta()}
          </Link>
        ) : (
          <Link to="/nutrition" className={textLink}>
            {m.today_nutrition_link()}
          </Link>
        )}
        {ready && target === undefined && (
          <Link to="/nutrition/goal" className={textLink}>
            {m.today_nutrition_goal_link()}
          </Link>
        )}
      </footer>
    </article>
  );
}

function RecentItem({
  userId,
  item,
  timeZone,
}: Readonly<{ userId: string | undefined; item: RecentSession; timeZone: string }>) {
  const locale = getLocale();
  if (item.kind === 'activity') {
    const { activity } = item;
    return (
      <div className="relative isolate flex items-center gap-3 py-2">
        {userId ? <RouteThumbnail userId={userId} activity={activity} /> : <SportIcon sport={activity.sport} />}
        <Link
          to="/endurance/$activityId"
          params={{ activityId: activity.id }}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-1 py-2 hover:bg-surface-muted after:absolute after:inset-0 after:z-[1]"
        >
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-semibold">
              {activity.title ?? activityTypeName(activity.sport, activity.subType)}
            </span>
            <span className="text-small text-muted">
              {formatStart(activity.startedAt, locale, timeZone)}
              {activity.distanceM !== null && ` · ${formatDistance(activity.distanceM, locale, activity.sport)}`}
              {' · '}
              {formatClock(activity.durationS)}
            </span>
          </span>
        </Link>
      </div>
    );
  }
  const { workout } = item;
  return (
    <Link
      to="/strength/workouts/$workoutId"
      params={{ workoutId: workout.id }}
      className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-1 py-2 hover:bg-surface-muted"
    >
      <img alt="" src="/fjord/pillar-strength.webp" className="fjord-thumb object-cover" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-semibold">{workout.title}</span>
        <span className="text-small text-muted">
          {m.today_workout_line({
            date: formatWorkoutStart(workout.startedAt, locale, workout.timeZone),
            exercises: String(workout.exerciseCount),
          })}
        </span>
      </span>
    </Link>
  );
}

function RecentCard({
  userId,
  recent,
  timeZone,
  retry,
}: Readonly<{ userId: string | undefined; recent: TodayData['recent']; timeZone: string; retry: () => void }>) {
  const empty = isReady(recent) && recent.length === 0;
  return (
    <section aria-labelledby="recent-title" className={`${cardBox} flex flex-col gap-2`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="recent-title" className="text-lead">
          {m.today_recent()}
        </h2>
        {isReady(recent) && !empty && (
          <Link to="/endurance" className={textLink}>
            {m.today_recent_all()}
          </Link>
        )}
      </div>
      {!isReady(recent) ? (
        <SlotState slot={recent} retry={retry} />
      ) : empty ? (
        <>
          <p className="text-small text-muted">{m.today_recent_empty()}</p>
          <p className="flex flex-wrap gap-3">
            <Link to="/endurance/upload" className={ctaLink}>
              <Icon name="uploadFile" size={18} />
              {m.today_form_cta()}
            </Link>
            <Link to="/strength/log" className={ctaLink}>
              <Icon name="fitnessCenter" size={18} />
              {m.today_strength_log()}
            </Link>
          </p>
        </>
      ) : (
        <ul className="divide-y divide-border">
          {recent.map((item) => (
            <li key={`${item.kind}-${item.id}`}>
              <RecentItem userId={userId} item={item} timeZone={timeZone} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The overview's cards: form and weekly goal, today's sessions, nutrition, recent sessions. */
export function TodayCards({ data, userId }: Readonly<{ userId?: string; data: TodayData }>) {
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 lg:gap-8">
      <div className="grid items-stretch gap-4 lg:grid-cols-12 lg:gap-6">
        <SessionCards plan={data.plan} today={data.today} retry={() => data.retry('plan')}>
          <FormCard week={data.week} retry={() => data.retry('week')} />
        </SessionCards>
        <NutritionCard nutrition={data.nutrition} retry={() => data.retry('nutrition')} />
      </div>
      <RecentCard userId={userId} recent={data.recent} timeZone={data.timeZone} retry={() => data.retry('recent')} />
    </div>
  );
}
