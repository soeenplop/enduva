import type { TrainingPlanDetail } from '@enduva/api-client';
import { PLAN_GENERATION_MAX_WEEKS, type PlanGenerationRequest, trainingExperiences } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { sportName } from '../activities/ui';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { subscribeToToday } from '../components/Today';
import { m } from '../paraglide/messages.js';
import { defaultChoices, withFocus } from '../plan/draft';
import { discardTrainingPlan, generateTrainingPlan, keepTrainingPlan, loadPlanDraft } from '../plan/generate.functions';
import { DraftResume, type DraftState, PlanPreview } from '../plan/PlanDraft';
import { localToday, mondayOf } from '../plan/week';
import type { GenerateError } from '../strength/generate.functions';
import { leaveOnSessionError, settle } from '../strength/queries';

/**
 * AI plan generation (#652): choices → the generated plan as a preview → keep it, or discard it and try again. The API
 * saves it as a draft (#695) that only this page shows until it is kept; one left behind is offered again here.
 */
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
  return (
    <>
      <PageHeader
        id="plan-generate-title"
        title={m.plan_generate_title()}
        subtitle={m.plan_generate_subtitle()}
        actions={
          <Link to="/plan" search={{}} className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.plan_generate_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {today === null ? (
          <p className="text-muted">{m.plan_loading()}</p>
        ) : (
          <CreatePlan userId={userId} today={today} />
        )}
      </div>
    </>
  );
}

type Status = 'idle' | 'generating' | GenerateError;

interface GenerationState {
  /** The generated plan: a draft the API saved, so keeping accepts it and discarding deletes it. */
  readonly plan: TrainingPlanDetail | null;
  /** A draft from an earlier visit, offered to continue with or discard. */
  readonly earlier: TrainingPlanDetail | null;
  readonly status: Status;
  readonly draftState: DraftState;
  /** True once a generation has started on this visit, so a late draft response can't take over the page. */
  readonly started: boolean;
}

type GenerationAction =
  | { readonly type: 'loaded'; readonly plan: TrainingPlanDetail }
  | { readonly type: 'continue' }
  | { readonly type: 'generate' }
  | { readonly type: 'generated'; readonly plan: TrainingPlanDetail }
  | { readonly type: 'generate_failed'; readonly error: Exclude<GenerateError, 'signed_out' | 'account_changed'> }
  | { readonly type: 'keep' }
  | { readonly type: 'keep_failed' }
  | { readonly type: 'discard' }
  | { readonly type: 'discard_failed' }
  | { readonly type: 'discarded' }
  | { readonly type: 'reset' };

const initialGenerationState: GenerationState = {
  plan: null,
  earlier: null,
  status: 'idle',
  draftState: 'idle',
  started: false,
};

function generationReducer(state: GenerationState, action: GenerationAction): GenerationState {
  switch (action.type) {
    case 'loaded':
      // Only while still editing the choices before any generation (matching iOS `phase == .editing`).
      if (state.started || state.status !== 'idle' || state.plan !== null || state.earlier !== null) return state;
      return { ...state, earlier: action.plan };
    case 'continue':
      if (state.earlier === null) return state;
      return { ...state, plan: state.earlier, earlier: null, draftState: 'idle' };
    case 'generate':
      return { ...state, started: true, status: 'generating', draftState: 'idle' };
    case 'generated':
      // The generation replaced any earlier draft.
      return { ...state, earlier: null, plan: action.plan, status: 'idle', draftState: 'idle' };
    case 'generate_failed':
      return { ...state, status: action.error };
    case 'keep':
      return { ...state, draftState: 'keeping' };
    case 'keep_failed':
      return { ...state, draftState: 'keep_failed' };
    case 'discard':
      return { ...state, draftState: 'discarding' };
    case 'discard_failed':
      return { ...state, draftState: 'discard_failed' };
    case 'discarded':
      return { ...state, plan: null, earlier: null, draftState: 'idle' };
    case 'reset':
      return initialGenerationState;
  }
}

export function CreatePlan({ userId, today }: Readonly<{ userId: string; today: string }>) {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState(() => defaultChoices(today));
  const [{ plan, earlier, status, draftState }, dispatch] = useReducer(generationReducer, initialGenerationState);
  const loadedUser = useRef(userId);
  const busy = status === 'generating' || draftState === 'keeping' || draftState === 'discarding';
  const set = (change: Partial<PlanGenerationRequest>) => setChoices((current) => ({ ...current, ...change }));
  const toggle = (sport: Sport, on: boolean) =>
    set({ sports: on ? [...choices.sports, sport] : choices.sports.filter((s) => s !== sport) });
  const missingSports = choices.focus !== 'strength' && choices.sports.length === 0;

  useEffect(() => {
    if (loadedUser.current !== userId) {
      loadedUser.current = userId;
      dispatch({ type: 'reset' });
    }
    let current = true;
    // Without it the page works as for a first visit.
    void loadPlanDraft({ data: { userId } })
      .then((result) => {
        if (current && result.ok && result.data !== null) dispatch({ type: 'loaded', plan: result.data });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [userId]);

  async function generate() {
    dispatch({ type: 'generate' });
    const result = await generateTrainingPlan({ data: { userId, choices } }).catch(() => ({
      ok: false as const,
      error: 'unavailable' as const,
    }));
    if (!result.ok) {
      if (result.error === 'signed_out' || result.error === 'account_changed')
        return void leaveOnSessionError(result.error, '/plan/new');
      return dispatch({ type: 'generate_failed', error: result.error });
    }
    dispatch({ type: 'generated', plan: result.plan });
  }

  /** Accepts the draft and opens it in the calendar. */
  async function keep(draft: TrainingPlanDetail) {
    dispatch({ type: 'keep' });
    const result = await settle(keepTrainingPlan({ data: { userId, id: draft.id } }));
    if (!result.ok) {
      if (!leaveOnSessionError(result.error, '/plan/new')) dispatch({ type: 'keep_failed' });
      return;
    }
    await queryClient.invalidateQueries({ queryKey: ['plan', userId] });
    await navigate({ to: '/plan', search: { week: mondayOf(draft.startDate) } });
  }

  /** Deletes the draft; `true` once it is gone. */
  async function discard(id: string): Promise<boolean> {
    dispatch({ type: 'discard' });
    const result = await settle(discardTrainingPlan({ data: { userId, id } }));
    // Already gone (deleted elsewhere) counts as discarded.
    if (!result.ok && result.error !== 'not_found') {
      if (leaveOnSessionError(result.error, '/plan/new')) return false;
      dispatch({ type: 'discard_failed' });
      return false;
    }
    dispatch({ type: 'discarded' });
    return true;
  }

  const error = status in errorText ? errorText[status as keyof typeof errorText] : undefined;

  if (earlier !== null && plan === null)
    return (
      <DraftResume
        plan={earlier}
        state={draftState}
        onContinue={() => dispatch({ type: 'continue' })}
        onDiscard={() => void discard(earlier.id)}
      />
    );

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
          state={draftState}
          onKeep={() => void keep(plan)}
          onDiscard={() => void discard(plan.id)}
          onRetry={() => void discard(plan.id).then((gone) => (gone ? generate() : undefined))}
        />
      )}
    </>
  );
}
