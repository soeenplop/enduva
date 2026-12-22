import type { CoachCard, CoachMacros, CoachMessage, CoachThread } from '@enduva/api-client';
import { COACH_MESSAGE_MAX_LENGTH } from '@enduva/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import { useCoachStream } from './useCoachStream';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { Icon } from '../components/icons';
import { primaryButton, secondaryButton, useHydrated } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { formatDay, kcal, mealName } from '../nutrition/DiaryUi';
import { formatAmount } from '../nutrition/ui';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { sessionName } from '../plan/session';
import { formatKg } from '../strength/workout-summary';
import {
  cardLink,
  coachThreadView,
  formatSeconds,
  formatSets,
  formatShare,
  type KnownCard,
  knownCard,
  withCard,
} from './coach';
import { type CoachError, type CoachOutcome, deleteThread, getThread, undoChange } from './coach.functions';
import { ActivityOverview, PlanOverview, SessionRows } from './CoachEnduranceCards';

const REDIRECT = '/coach';

export const coachThreadQuery = (userId: string) =>
  queryOptions({ queryKey: ['ai', userId, 'coach'], queryFn: () => getThread({ data: { userId } }) });

const failed = <T,>(): CoachOutcome<T> => ({ ok: false, error: 'unavailable' });

function leave(error: CoachError): boolean {
  if (error === 'signed_out') window.location.assign(`/sign-in?redirect=${encodeURIComponent(REDIRECT)}`);
  else if (error === 'account_changed') window.location.reload();
  else return false;
  return true;
}

function ConsentHint({ text }: Readonly<{ text: string }>) {
  return (
    <p className={`${box} p-4 text-small text-muted`}>
      {text}{' '}
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}

const sendErrorText: Partial<Record<CoachError, () => string>> = {
  quota_exceeded: m.coach_error_quota,
  busy: m.coach_error_busy,
  invalid: m.coach_error_invalid,
  not_configured: m.coach_not_configured,
  ai_consent_required: m.coach_ai_consent_required,
  consent_required: m.coach_health_consent_required,
};

/**
 * The coach chat (#86, ADR-0011): one thread with the user's messages and the coach's replies. When the coach changed
 * something, its reply carries a card per change, with an overview, an undo action and a link to the object.
 */
export function CoachChatPage({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const query = coachThreadQuery(userId);
  const result = useQuery(query);
  const failure = result.data?.ok === false ? result.data.error : undefined;
  useAccountGuard([failure === 'signed_out' ? null : failure], REDIRECT);
  const view = coachThreadView(result.data);
  const [text, setText] = useState('');
  const stream = useCoachStream(userId);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Without the health-data consent the thread can't be read, but it can still be deleted (the API allows it).
  const [cleared, setCleared] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const messages = view.kind === 'thread' ? view.messages : [];
  useEffect(() => {
    // A block, not an expression: newer browsers return a promise, which React would call as the effect's cleanup.
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, sending, stream.draft]);

  const update = (fn: (thread: CoachThread) => CoachThread) =>
    queryClient.setQueryData(query.queryKey, (old) =>
      old?.ok === true ? { ok: true as const, data: fn(old.data) } : old,
    );

  async function send(event: FormEvent) {
    event.preventDefault();
    const message = text.trim();
    if (message === '' || sending !== null) return;
    setSending(message);
    setError(null);
    setText('');
    const outcome = await stream.send(message);
    if (!outcome) {
      await queryClient.cancelQueries({ queryKey: query.queryKey });
      const settled = await getThread({ data: { userId, recover: true } }).catch(failed<CoachThread>);
      await queryClient.cancelQueries({ queryKey: query.queryKey });
      queryClient.setQueryData(query.queryKey, settled);
      if (!settled.ok && leave(settled.error)) return;
      setSending(null);
      setError(m.coach_interrupted());
      return;
    }
    setSending(null);
    if (outcome.ok) {
      update((thread) => ({
        ...thread,
        messages: [
          ...thread.messages.filter((item) => item.id !== outcome.data.message.id && item.id !== outcome.data.reply.id),
          outcome.data.message,
          outcome.data.reply,
        ],
      }));
      return;
    }
    if (leave(outcome.error)) return;
    setText(message);
    setError((sendErrorText[outcome.error] ?? m.coach_error_failed)());
  }

  async function clear() {
    if (!window.confirm(m.coach_delete_confirm())) return;
    setDeleteError(null);
    const outcome = await deleteThread({ data: { userId } }).catch(failed<true>);
    if (outcome.ok) {
      update((thread) => ({ ...thread, messages: [] }));
      setCleared(true);
    } else if (!leave(outcome.error)) setDeleteError(m.coach_delete_failed());
  }
  const canDelete = messages.length > 0 || (view.kind === 'health_consent_required' && !cleared);

  const onUndone = (card: CoachCard) => update((thread) => ({ ...thread, messages: withCard(thread.messages, card) }));
  const canSend = view.kind === 'thread' && view.availability === 'available';

  return (
    <>
      <PageHeader
        id="coach-title"
        title={m.coach_title()}
        subtitle={m.coach_subtitle()}
        actions={
          canDelete ? (
            <button
              type="button"
              className={secondaryButton}
              disabled={!hydrated || sending !== null}
              onClick={() => void clear()}
            >
              <Icon name="delete" />
              <span className="ml-2">{m.coach_delete_history()}</span>
            </button>
          ) : undefined
        }
      />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        {deleteError !== null && (
          <p role="alert" className="text-small text-danger">
            {deleteError}
          </p>
        )}
        {result.isPending && <p className="text-muted">{m.coach_loading()}</p>}
        {(result.isError || view.kind === 'error') && (
          <LoadError message={m.coach_load_error()} onRetry={() => void result.refetch()} />
        )}
        {view.kind === 'health_consent_required' && <ConsentHint text={m.coach_health_consent_required()} />}
        {view.kind === 'thread' && view.availability === 'not_configured' && (
          <p className={`${box} p-4 text-small text-muted`}>{m.coach_not_configured()}</p>
        )}
        {view.kind === 'thread' && view.availability === 'ai_consent_required' && (
          <ConsentHint text={m.coach_ai_consent_required()} />
        )}
        {canSend && !view.nutrition && <ConsentHint text={m.coach_nutrition_hint()} />}
        {view.kind === 'thread' && (
          <section aria-labelledby="coach-title" className="flex flex-col gap-4">
            {messages.length === 0 && sending === null && <p className="text-muted">{m.coach_empty()}</p>}
            {messages.map((message) => (
              <Message key={message.id} message={message} userId={userId} onUndone={onUndone} />
            ))}
            {sending !== null && (
              <>
                <Bubble mine>{sending}</Bubble>
                {stream.draft && (
                  <Bubble mine={false} streaming>
                    {stream.draft}
                  </Bubble>
                )}
                <p className="text-small text-muted" role="status">
                  {stream.working ? m.coach_tool_progress() : m.coach_sending()}
                </p>
              </>
            )}
            <div ref={end} />
          </section>
        )}
        {canSend && (
          <form onSubmit={(e) => void send(e)} className={`${box} flex flex-col gap-2 p-3`}>
            {error !== null && (
              <p role="alert" className="text-small text-danger">
                {error}
              </p>
            )}
            <label htmlFor="coach-input" className="sr-only">
              {m.coach_input_label()}
            </label>
            <textarea
              id="coach-input"
              value={text}
              maxLength={COACH_MESSAGE_MAX_LENGTH}
              rows={2}
              placeholder={m.coach_placeholder()}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="min-h-11 w-full resize-y rounded-md border border-border bg-surface px-3 py-2"
            />
            <div className="flex items-center justify-between gap-4">
              <p className="text-caption text-muted">{m.coach_ai_note()}</p>
              <button
                type="submit"
                className={primaryButton}
                disabled={!hydrated || sending !== null || text.trim() === ''}
              >
                {m.coach_send()}
              </button>
            </div>
          </form>
        )}
      </div>
    </>
  );
}

function Bubble({
  mine,
  children,
  streaming = false,
}: Readonly<{ mine: boolean; children: string; streaming?: boolean }>) {
  return (
    <div className={`flex flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
      <span className="text-caption font-semibold text-muted">{mine ? m.coach_you() : m.coach_name()}</span>
      <div
        className={`max-w-[85%] rounded-lg px-4 py-3 overflow-x-auto wrap-anywhere ${
          mine
            ? 'whitespace-pre-wrap bg-primary-container text-on-primary-container'
            : 'border border-border bg-surface'
        }`}
      >
        {mine ? (
          children
        ) : (
          <Streamdown
            mode={streaming ? 'streaming' : 'static'}
            isAnimating={streaming}
            controls={false}
            skipHtml
            allowedElements={[
              'p',
              'strong',
              'em',
              'del',
              'ul',
              'ol',
              'li',
              'h1',
              'h2',
              'h3',
              'h4',
              'h5',
              'h6',
              'blockquote',
              'code',
              'pre',
              'br',
              'hr',
              'table',
              'thead',
              'tbody',
              'tr',
              'th',
              'td',
            ]}
            unwrapDisallowed
          >
            {children}
          </Streamdown>
        )}
      </div>
    </div>
  );
}

function Message({
  message,
  userId,
  onUndone,
}: Readonly<{ message: CoachMessage; userId: string; onUndone: (card: CoachCard) => void }>) {
  const mine = message.role === 'user';
  const cards = message.cards.flatMap((card) => {
    const known = knownCard(card);
    return known === undefined ? [] : [known];
  });
  return (
    <div className="flex flex-col gap-2">
      {message.text !== '' && <Bubble mine={mine}>{message.text}</Bubble>}
      {cards.map((card) => (
        <ChangeCard key={card.id} card={card} userId={userId} onUndone={onUndone} />
      ))}
    </div>
  );
}

const macrosLine = (n: CoachMacros) =>
  m.coach_card_macros({
    protein: formatAmount(n.protein ?? 0, 'g'),
    carbs: formatAmount(n.carbohydrate ?? 0, 'g'),
    fat: formatAmount(n.fat ?? 0, 'g'),
  });

const actionText = (card: KnownCard) =>
  card.undoneAt !== undefined
    ? m.coach_card_undone()
    : card.action === 'deleted'
      ? m.coach_card_deleted()
      : card.action === 'updated'
        ? m.coach_card_updated()
        : m.coach_card_created();

function ChangeCard({
  card,
  userId,
  onUndone,
}: Readonly<{ card: KnownCard; userId: string; onUndone: (card: CoachCard) => void }>) {
  const hydrated = useHydrated();
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = cardLink(card);
  const undone = card.undoneAt !== undefined;

  async function undo() {
    setUndoing(true);
    setError(null);
    const outcome = await undoChange({ data: { userId, id: card.id } }).catch(failed<CoachCard>);
    setUndoing(false);
    if (outcome.ok) return onUndone(outcome.data);
    if (leave(outcome.error)) return;
    setError(outcome.error === 'change_conflict' ? m.coach_card_conflict() : m.coach_card_undo_failed());
  }

  return (
    <article className={`${box} ml-0 flex max-w-[85%] flex-col gap-3 p-4 ${undone ? 'opacity-70' : ''}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">
          <CardTitle card={card} />
        </h3>
        <span className="text-caption font-semibold tracking-wide text-muted uppercase">{actionText(card)}</span>
      </header>
      <CardBody card={card} />
      {error !== null && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!undone && (
          <button type="button" className={secondaryButton} disabled={!hydrated || undoing} onClick={() => void undo()}>
            {undoing ? m.coach_card_undoing() : m.coach_card_undo()}
          </button>
        )}
        {link !== undefined && (
          <Link {...link} className={secondaryButton}>
            {link.to === '/nutrition'
              ? m.coach_card_open_day()
              : link.to === '/plan'
                ? m.coach_card_open_plan()
                : m.coach_card_open()}
          </Link>
        )}
      </div>
    </article>
  );
}

function CardTitle({ card }: Readonly<{ card: KnownCard }>) {
  if (card.kind === 'meal') {
    const meal = mealName[card.meal.meal as keyof typeof mealName];
    return (
      <>
        {meal === undefined ? card.meal.meal : meal()} · {formatDay(card.meal.date, 'short')}
      </>
    );
  }
  if (card.kind === 'recipe') return <>{`${m.coach_card_recipe()}: ${card.recipe.name}`}</>;
  if (card.kind === 'workout')
    return (
      <>
        {card.workout.title} · {formatDay(card.workout.date, 'short')}
      </>
    );
  if (card.kind === 'routine') return <>{`${m.coach_card_routine()}: ${card.routine.name}`}</>;
  if (card.kind === 'plan') return <>{`${m.coach_card_plan()}: ${card.plan.name}`}</>;
  if (card.kind === 'sessions') return <>{card.sessions.planName}</>;
  if (card.kind === 'activity')
    return (
      <>
        {sessionName({ ...card.activity, kind: 'endurance' })} · {formatDay(card.activity.date, 'short')}
      </>
    );
  return <>{`${m.coach_card_dish()}: ${card.dish.name}`}</>;
}

/** A workout's or routine's exercises, each with its sets in a line per group of equal ones. */
function StrengthExercises({
  exercises,
}: Readonly<{
  exercises: readonly {
    name: string | null;
    restS?: number | null;
    sets: readonly Parameters<typeof formatSets>[0][];
  }[];
}>) {
  const locale = getLocale();
  return (
    <ul className="flex flex-col gap-2 text-small">
      {exercises.map((exercise, index) => (
        <li key={index} className="flex justify-between gap-4">
          <span>
            {exercise.name ?? m.routine_exercise_unknown()}
            {exercise.restS != null && exercise.restS > 0 && (
              <span className="block text-caption text-muted">
                {m.coach_card_rest({ time: formatSeconds(exercise.restS) })}
              </span>
            )}
          </span>
          <span className="shrink-0 text-right text-muted tabular-nums">
            {exercise.sets.map((set, i) => (
              <span key={i} className="block">
                {formatSets(set, locale)}
              </span>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

function CardBody({ card }: Readonly<{ card: KnownCard }>) {
  const locale = getLocale();
  if (card.kind === 'meal') {
    return (
      <>
        <ul className="flex flex-col gap-1 text-small">
          {card.meal.items.map((item) => (
            <li
              key={item.entryId}
              className={`flex justify-between gap-4 ${item.removed ? 'text-muted line-through' : ''} ${
                item.changed && !item.removed ? 'font-semibold' : ''
              }`}
            >
              <span>
                {item.name ?? '–'}
                {item.amount !== null &&
                  ` · ${formatAmount(item.amount, item.amountUnit ?? 'g')} ${item.amountUnit ?? 'g'}`}
              </span>
              <span className="shrink-0">{kcal(item.nutrients.energyKcal)}</span>
            </li>
          ))}
        </ul>
        <p className="flex justify-between gap-4 border-t border-border pt-2 text-small">
          <span className="font-semibold">
            {m.coach_card_total()} · {kcal(card.meal.totals.energyKcal)}
          </span>
          <span className="text-muted">{macrosLine(card.meal.totals)}</span>
        </p>
      </>
    );
  }
  if (card.kind === 'workout') {
    const { durationMin, volumeKg, rpe, exercises } = card.workout;
    return (
      <>
        <p className="text-small">
          {[
            m.coach_card_minutes({ count: durationMin }),
            ...(volumeKg > 0 ? [m.coach_card_volume({ volume: formatKg(volumeKg, locale) })] : []),
            ...(rpe === null ? [] : [m.coach_card_rpe({ value: rpe })]),
          ].join(' · ')}
        </p>
        <StrengthExercises exercises={exercises} />
      </>
    );
  }
  if (card.kind === 'routine') return <StrengthExercises exercises={card.routine.exercises} />;
  if (card.kind === 'plan') return <PlanOverview plan={card.plan} />;
  if (card.kind === 'sessions') return <SessionRows sessions={card.sessions.sessions} />;
  if (card.kind === 'activity') return <ActivityOverview activity={card.activity} />;
  const item = card.kind === 'recipe' ? card.recipe : card.dish;
  return (
    <>
      <p className="text-small">
        {kcal(item.nutrients.energyKcal)} · {macrosLine(item.nutrients)}
        {item.servings !== null && ` · ${m.coach_card_servings({ count: formatAmount(item.servings, '') })}`}
      </p>
      <ul className="flex flex-col gap-1 text-small text-muted">
        {item.ingredients.map((ingredient, index) => (
          <li key={index} className="flex justify-between gap-4">
            <span>
              {ingredient.name} · {formatAmount(ingredient.amount, ingredient.amountUnit)} {ingredient.amountUnit}
            </span>
            {ingredient.energyKcal !== null && <span className="shrink-0">{kcal(ingredient.energyKcal)}</span>}
          </li>
        ))}
      </ul>
      {card.kind === 'dish' && (
        <div className="flex flex-col gap-1 text-small">
          <p>
            {m.coach_card_cooked({ date: formatDay(card.dish.cookedOn, 'short') })} ·{' '}
            {card.dish.finished
              ? m.coach_card_finished()
              : m.coach_card_left({ share: formatShare(card.dish.remainingFraction, locale) })}
          </p>
          {card.dish.portions.map((portion) => {
            const meal = mealName[portion.meal as keyof typeof mealName];
            return (
              <p key={portion.entryId} className="text-muted">
                {m.coach_card_portion({
                  share: formatShare(portion.fraction, locale),
                  meal: meal === undefined ? portion.meal : meal(),
                  date: formatDay(portion.date, 'short'),
                })}
              </p>
            );
          })}
        </div>
      )}
    </>
  );
}
