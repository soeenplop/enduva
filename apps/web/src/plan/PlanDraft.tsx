import type { PlannedSession, TrainingPlanDetail } from '@enduva/api-client';
import { box } from '../activities/ui';
import { card, primaryButton, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { draftWeeks } from './draft';
import { sessionIcon, sessionName, targetLine } from './session';
import { dayLabel } from './week';

// The "Create plan" page's draft (#652, #695): the generated plan by week with Keep, Retry and Discard, and the offer
// to continue with a draft left behind on an earlier visit.

/** What is running on the draft, or what failed. */
export type DraftState = 'idle' | 'keeping' | 'keep_failed' | 'discarding' | 'discard_failed';

export function PlanPreview({
  plan,
  state,
  onKeep,
  onDiscard,
  onRetry,
}: Readonly<{
  plan: TrainingPlanDetail;
  state: DraftState;
  onKeep: () => void;
  onDiscard: () => void;
  onRetry: () => void;
}>) {
  const locale = getLocale();
  const busy = state === 'keeping' || state === 'discarding';
  return (
    <section aria-labelledby="plan-draft-title" className="flex flex-col gap-4">
      <h2 id="plan-draft-title" className="text-lead font-bold">
        {plan.name}
      </h2>
      {plan.goal !== null && <p>{plan.goal}</p>}
      <p className="text-small text-muted">
        {m.plan_generate_draft_note()} {m.plan_generate_note()}
      </p>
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
        {(state === 'keeping' || state === 'discarding') && (
          <p role="status" className="text-muted">
            {state === 'keeping' ? m.plan_generate_keeping() : m.plan_generate_discarding()}
          </p>
        )}
        {(state === 'keep_failed' || state === 'discard_failed') && (
          <p role="alert" className="text-danger">
            {state === 'keep_failed' ? m.plan_generate_keep_error() : m.plan_generate_discard_error()}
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

/** The offer to continue with a draft from an earlier visit, or to discard it. */
export function DraftResume({
  plan,
  state,
  onContinue,
  onDiscard,
}: Readonly<{
  plan: TrainingPlanDetail;
  state: DraftState;
  onContinue: () => void;
  onDiscard: () => void;
}>) {
  const busy = state === 'discarding';
  return (
    <section aria-labelledby="plan-draft-resume-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="plan-draft-resume-title" className="text-lead font-bold">
        {m.plan_generate_resume_title()}
      </h2>
      <p>{m.plan_generate_resume_text({ name: plan.name })}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryButton} disabled={busy} onClick={onContinue}>
          {m.plan_generate_resume_continue()}
        </button>
        <button type="button" className={`${secondaryButton} h-11`} disabled={busy} onClick={onDiscard}>
          {m.plan_generate_discard()}
        </button>
        {busy && (
          <p role="status" className="text-muted">
            {m.plan_generate_discarding()}
          </p>
        )}
        {state === 'discard_failed' && (
          <p role="alert" className="text-danger">
            {m.plan_generate_discard_error()}
          </p>
        )}
      </div>
    </section>
  );
}
