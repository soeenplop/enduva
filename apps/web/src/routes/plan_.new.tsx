import type { PlannedSession, TrainingPlanDetail } from '@enduva/api-client';
import { PLAN_GENERATION_MAX_WEEKS, type PlanGenerationRequest, trainingExperiences } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { box, sportName } from '../activities/ui';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { subscribeToToday } from '../components/Today';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { defaultChoices, draftWeeks, withFocus } from '../plan/draft';
import { discardTrainingPlan, generateTrainingPlan } from '../plan/generate.functions';
import { sessionIcon, sessionName, targetLine } from '../plan/session';
import { dayLabel, localToday, mondayOf } from '../plan/week';
import type { GenerateError } from '../strength/generate.functions';
import { leaveOnSessionError, settle } from '../strength/queries';

/** AI plan generation (#652): choices → the generated plan as a preview → keep it, or discard it and try again. */
export const Route = createFileRoute('/plan_/new')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  head: () => ({ meta: [{ title: `${m.plan_generate_title()} · ${m.meta_title()}` }] }),
  component: CreatePlanPage,
});

type Focus = PlanGenerationRequest['focus'];
type Sport = PlanGenerationRequest['sports'][number];

const focusName = {
  endurance: m.plan_focus_endurance,
  strength: m.plan_focus_strength,
  hybrid: m.plan_focus_hybrid,
} satisfies Record<Focus, () => string>;
const experienceName = {
  beginner: m.routine_experience_beginner,
  intermediate: m.routine_experience_intermediate,
  advanced: m.routine_experience_advanced,
} satisfies Record<(typeof trainingExperiences)[number], () => string>;
const sports: readonly Sport[] = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water'];
const MAX_SPORTS = 3;

const errorText: Record<Exclude<GenerateError, 'signed_out' | 'account_changed'>, () => string> = {
  ai_consent_required: m.plan_generate_ai_consent,
  consent_required: m.plan_generate_health_consent,
  quota_exceeded: m.plan_generate_quota,
  busy: m.plan_generate_busy,
  not_configured: m.plan_generate_not_configured,
  no_program: m.plan_generate_no_plan,
  unavailable: m.plan_generate_error,
};

// Today only exists in the browser (the server's day could be another); null while rendering on the server.
const useToday = () => useSyncExternalStore(subscribeToToday, localToday, () => null);

function CreatePlanPage() {
  const { userId } = Route.useRouteContext();
  const today = useToday();
  // The API saves the plan as it generates it: while one is generated or shown, Keep and Discard are the way out.
  const [locked, setLocked] = useState(false);
  return (
    <>
      <PageHeader
        id="plan-generate-title"
        title={m.plan_generate_title()}
        subtitle={m.plan_generate_subtitle()}
        actions={
          !locked && (
            <Link to="/plan" search={{}} className={`${secondaryButton} min-h-11 gap-2`}>
              <Icon name="arrowBack" size={18} />
              {m.plan_generate_back()}
            </Link>
          )
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {today === null ? (
          <p className="text-muted">{m.plan_loading()}</p>
        ) : (
          <CreatePlan userId={userId} today={today} onLock={setLocked} />
        )}
      </div>
    </>
  );
}

type Status = 'idle' | 'generating' | 'discarding' | 'discard_failed' | GenerateError;

function CreatePlan({
  userId,
  today,
  onLock,
}: Readonly<{ userId: string; today: string; onLock: (locked: boolean) => void }>) {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState(() => defaultChoices(today));
  /** The generated plan: already saved by the API, so discarding deletes it. */
  const [plan, setPlan] = useState<TrainingPlanDetail | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const busy = status === 'generating' || status === 'discarding';
  const set = (change: Partial<PlanGenerationRequest>) => setChoices((current) => ({ ...current, ...change }));
  const toggle = (sport: Sport, on: boolean) =>
    set({ sports: on ? [...choices.sports, sport] : choices.sports.filter((s) => s !== sport) });
  const missingSports = choices.focus !== 'strength' && choices.sports.length === 0;
  const locked = plan !== null || busy;
  useEffect(() => onLock(locked), [locked, onLock]);

  async function generate() {
    setStatus('generating');
    const result = await generateTrainingPlan({ data: { userId, choices } }).catch(() => ({
      ok: false as const,
      error: 'unavailable' as const,
    }));
    if (!result.ok) {
      if (result.error === 'signed_out' || result.error === 'account_changed')
        return void leaveOnSessionError(result.error, '/plan/new');
      return setStatus(result.error);
    }
    setPlan(result.plan);
    setStatus('idle');
    await queryClient.invalidateQueries({ queryKey: ['plan', userId] });
  }

  /** Deletes the generated plan; `true` once it is gone. */
  async function discard(id: string): Promise<boolean> {
    setStatus('discarding');
    const result = await settle(discardTrainingPlan({ data: { userId, id } }));
    // Already gone (deleted elsewhere) counts as discarded.
    if (!result.ok && result.error !== 'not_found') {
      if (leaveOnSessionError(result.error, '/plan/new')) return false;
      setStatus('discard_failed');
      return false;
    }
    setPlan(null);
    setStatus('idle');
    await queryClient.invalidateQueries({ queryKey: ['plan', userId] });
    return true;
  }

  const error = status in errorText ? errorText[status as keyof typeof errorText] : undefined;

  return (
    <>
      <form
        className={`${card} flex flex-col gap-4`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!missingSports) void generate();
        }}
      >
        <fieldset disabled={plan !== null} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={m.plan_generate_focus()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.focus}
                  onChange={(e) => setChoices(withFocus(choices, e.currentTarget.value as Focus))}
                >
                  {(Object.keys(focusName) as Focus[]).map((focus) => (
                    <option key={focus} value={focus}>
                      {focusName[focus]()}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.routine_generate_experience()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.experience}
                  onChange={(e) => set({ experience: e.currentTarget.value as PlanGenerationRequest['experience'] })}
                >
                  {trainingExperiences.map((level) => (
                    <option key={level} value={level}>
                      {experienceName[level]()}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.plan_generate_start()}
              type="date"
              required
              min={today}
              value={choices.startDate}
              onChange={(e) => set({ startDate: e.currentTarget.value })}
            />
            <Field
              label={m.plan_generate_weeks()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.weeks}
                  onChange={(e) => set({ weeks: Number(e.currentTarget.value) })}
                >
                  {Array.from({ length: PLAN_GENERATION_MAX_WEEKS }, (_, i) => i + 1).map((weeks) => (
                    <option key={weeks} value={weeks}>
                      {weeks}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.plan_generate_days()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.daysPerWeek}
                  onChange={(e) => set({ daysPerWeek: Number(e.currentTarget.value) })}
                >
                  {[1, 2, 3, 4, 5, 6].map((days) => (
                    <option key={days} value={days}>
                      {days}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.plan_generate_hours()}
              type="number"
              required
              min={1}
              max={20}
              step={0.5}
              value={choices.hoursPerWeek}
              onChange={(e) => set({ hoursPerWeek: e.currentTarget.valueAsNumber })}
            />
          </div>
          {choices.focus !== 'strength' && (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-small font-semibold">{m.plan_generate_sports()}</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {sports.map((sport) => {
                  const checked = choices.sports.includes(sport);
                  return (
                    <label key={sport} className="flex min-h-11 items-center gap-2">
                      <input
                        type="checkbox"
                        className="size-5"
                        checked={checked}
                        disabled={!checked && choices.sports.length >= MAX_SPORTS}
                        onChange={(e) => toggle(sport, e.currentTarget.checked)}
                      />
                      {sportName[sport]()}
                    </label>
                  );
                })}
              </div>
              {missingSports && <p className="text-small text-danger">{m.plan_generate_sports_required()}</p>}
            </fieldset>
          )}
          <Field
            label={m.plan_generate_goal()}
            hint={m.plan_generate_goal_hint()}
            maxLength={300}
            value={choices.goal ?? ''}
            onChange={(e) => set({ goal: e.currentTarget.value.trim() === '' ? null : e.currentTarget.value })}
          />
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          {plan === null && (
            <button
              type="submit"
              className={`${primaryButton} gap-2`}
              disabled={!hydrated || busy || missingSports || !Number.isFinite(choices.hoursPerWeek)}
            >
              <Icon name="add" size={18} />
              {m.plan_generate_submit()}
            </button>
          )}
          {status === 'generating' && (
            <p role="status" className="text-muted">
              {m.plan_generate_pending()}
            </p>
          )}
          {error !== undefined && (
            <p role="alert" className="text-danger">
              {error()}{' '}
              {(status === 'ai_consent_required' || status === 'consent_required') && (
                <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
                  {m.endurance_consent_link()}
                </Link>
              )}
            </p>
          )}
        </div>
      </form>
      {plan !== null && (
        <PlanPreview
          plan={plan}
          busy={busy}
          discarding={status === 'discarding'}
          failed={status === 'discard_failed'}
          onKeep={() => void navigate({ to: '/plan', search: { week: mondayOf(plan.startDate) } })}
          onDiscard={() => void discard(plan.id)}
          onRetry={() => void discard(plan.id).then((gone) => (gone ? generate() : undefined))}
        />
      )}
    </>
  );
}

function PlanPreview({
  plan,
  busy,
  discarding,
  failed,
  onKeep,
  onDiscard,
  onRetry,
}: Readonly<{
  plan: TrainingPlanDetail;
  busy: boolean;
  discarding: boolean;
  failed: boolean;
  onKeep: () => void;
  onDiscard: () => void;
  onRetry: () => void;
}>) {
  const locale = getLocale();
  return (
    <section aria-labelledby="plan-draft-title" className="flex flex-col gap-4">
      <h2 id="plan-draft-title" className="text-lead font-bold">
        {plan.name}
      </h2>
      {plan.goal !== null && <p>{plan.goal}</p>}
      <p className="text-small text-muted">{m.plan_generate_note()}</p>
      {draftWeeks(plan).map((week) => (
        <section
          key={week.number}
          aria-label={m.plan_generate_week({ number: String(week.number) })}
          className={`${box} flex flex-col`}
        >
          <h3 className="border-b border-border px-4 py-2 font-bold">
            {m.plan_generate_week({ number: String(week.number) })}
          </h3>
          <ul className="divide-y divide-border">
            {week.days.map((day) => (
              <li key={day.date} className="flex flex-col gap-1 px-4 py-2 sm:flex-row sm:gap-4">
                <span className="shrink-0 text-small font-semibold text-muted sm:w-28">
                  {dayLabel(day.date, locale, { weekday: 'short', day: 'numeric', month: 'short' })}
                </span>
                <ul className="flex min-w-0 flex-1 flex-col gap-1">
                  {day.sessions.length === 0 ? (
                    <li className="text-small text-muted">{m.plan_day_empty()}</li>
                  ) : (
                    day.sessions.map((session) => <DraftSession key={session.id} session={session} />)
                  )}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryButton} disabled={busy} onClick={onKeep}>
          {m.plan_generate_keep()}
        </button>
        <button type="button" className={`${secondaryButton} h-11`} disabled={busy} onClick={onRetry}>
          {m.plan_generate_retry()}
        </button>
        <button type="button" className={`${secondaryButton} h-11`} disabled={busy} onClick={onDiscard}>
          {m.plan_generate_discard()}
        </button>
        {discarding && (
          <p role="status" className="text-muted">
            {m.plan_generate_discarding()}
          </p>
        )}
        {failed && (
          <p role="alert" className="text-danger">
            {m.plan_generate_discard_error()}
          </p>
        )}
      </div>
    </section>
  );
}

function DraftSession({ session }: Readonly<{ session: PlannedSession }>) {
  const targets = targetLine(session.targets);
  return (
    <li className="flex items-center gap-2">
      <Icon name={sessionIcon(session)} size={18} />
      <span className="font-semibold">{sessionName(session)}</span>
      {targets !== '' && <span className="text-small text-muted">{targets}</span>}
    </li>
  );
}
