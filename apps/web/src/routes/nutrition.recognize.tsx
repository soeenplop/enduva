import type { AiRecognition, AiRecognitionDish, AiRecognitionItem, DiaryMeal } from '@enduva/api-client';
import { AI_RECOGNITION_MAX_PHOTO_BYTES, AI_RECOGNITION_MAX_TEXT } from '@enduva/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useRef, useState } from 'react';
import { box } from '../activities/ui';
import {
  card,
  controlClass,
  Field,
  primaryButton,
  secondaryButton,
  selectControl,
  useHydrated,
} from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { fromCatalog, fromCustom, type LoggableFood, meals } from '../nutrition/diary';
import { formatDay, kcal, mealName, useToday, writeErrorText } from '../nutrition/DiaryUi';
import type { LabelScanError } from '../nutrition/label.functions';
import { PHOTO_TYPES } from '../nutrition/LabelScan';
import { customFoodsQuery, foodQuery, loaded } from '../nutrition/queries';
import {
  catalogMatches,
  choiceKcal,
  type Choice,
  type Destination,
  type DishDraft,
  entryFor,
  groupItems,
  ingredientFor,
  initialDishDrafts,
  initialDrafts,
  type ItemDraft,
  parseAmount,
  parseShare,
  stepOf,
  storeDestination,
  storedDestination,
} from '../nutrition/recognition';
import {
  answerRecognition,
  getWrittenDishes,
  saveRecognitionEntries,
  getRecognition,
  startRecognition,
  submitRecognition,
} from '../nutrition/recognition.functions';
import { kcalPer100 } from '../nutrition/ui';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { validateAddSearch } from './nutrition.add';

interface RecognizeSearch {
  readonly date?: string;
  readonly meal?: DiaryMeal;
  readonly id?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute('/nutrition/recognize')({
  validateSearch: (search: Record<string, unknown>): RecognizeSearch => {
    const { date, meal } = validateAddSearch(search);
    const id = search['id'];
    return {
      ...(date !== undefined && { date }),
      ...(meal !== undefined && { meal }),
      ...(typeof id === 'string' && UUID.test(id) && { id }),
    };
  },
  head: () => ({ meta: [{ title: `${m.recognition_title()} · ${m.meta_title()}` }] }),
  component: RecognizePage,
});

/** How long to wait between polls while the worker recognises the meal. */
const POLL_MS = 2_000;

type StartError = LabelScanError | 'too_large' | 'upload_failed' | 'missing_input';

const errorText = (error: StartError): string => {
  switch (error) {
    case 'ai_consent_required':
      return m.recognition_ai_consent();
    case 'consent_required':
      return m.recognition_health_consent();
    case 'quota_exceeded':
      return m.label_scan_quota();
    case 'busy':
      return m.recognition_busy();
    case 'not_configured':
      return m.recognition_not_configured();
    case 'not_a_photo':
      return m.label_scan_not_a_photo();
    case 'too_large':
      return m.label_scan_too_large();
    case 'missing_input':
      return m.recognition_missing_input();
    case 'signed_out':
    case 'account_changed':
      return m.label_scan_signed_out();
    case 'upload_failed':
      return m.recognition_photo_failed();
    case 'unreadable':
    case 'unavailable':
      return m.recognition_failed();
  }
};

/** An error, with the link to the consents where one is missing. */
function ErrorMessage({ error }: Readonly<{ error: StartError }>) {
  return (
    <p role="alert" className="text-danger">
      {errorText(error)}
      {(error === 'ai_consent_required' || error === 'consent_required') && (
        <>
          {' '}
          <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
            {m.endurance_consent_link()}
          </Link>
        </>
      )}
    </p>
  );
}

/**
 * AI meal recognition (task 3.8c): a description and/or a photo goes to the API, the worker recognises the items
 * (the page polls), the user answers the clarifying questions or skips them, reviews the items and confirms; only
 * then are diary entries written. The recognition's id is in the URL, so a reload resumes it.
 */
function RecognizePage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const today = useToday();
  const navigate = useNavigate();
  const date = search.date ?? today;
  const meal = search.meal ?? 'snack';
  if (date === null) return <p className="text-muted">{m.foods_loading()}</p>;
  const target = { date, meal };
  const restart = () => void navigate({ to: '/nutrition/recognize', search: target });
  return (
    <>
      <PageHeader
        id="recognize-title"
        title={m.recognition_title()}
        subtitle={`${mealName[meal]()} · ${formatDay(date)}`}
        actions={
          <Link to="/nutrition/add" search={target} className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.diary_back_to_add()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {search.id === undefined ? (
          <StartForm
            userId={userId}
            onStarted={(id) => void navigate({ to: '/nutrition/recognize', search: { ...search, id }, replace: true })}
          />
        ) : (
          <Recognition key={search.id} userId={userId} id={search.id} target={target} onRestart={restart} />
        )}
      </div>
    </>
  );
}

function StartForm({ userId, onStarted }: Readonly<{ userId: string; onStarted: (id: string) => void }>) {
  const hydrated = useHydrated();
  const [state, setState] = useState<'idle' | 'sending' | { error: StartError }>('idle');

  async function start(text: string, photo: File | undefined) {
    if (text === '' && photo === undefined) return setState({ error: 'missing_input' });
    if (photo !== undefined && !PHOTO_TYPES.includes(photo.type)) return setState({ error: 'not_a_photo' });
    if (photo !== undefined && photo.size > AI_RECOGNITION_MAX_PHOTO_BYTES) return setState({ error: 'too_large' });
    setState('sending');
    // The review groups dishes (#612), so ask for them.
    const request = { ...(text !== '' && { text }), photo: photo !== undefined, dishes: true };
    const started = await startRecognition({ data: { userId, request } });
    if (!started.ok) return setState({ error: started.error });
    const { recognition, upload } = started.data;
    if (photo !== undefined && upload !== undefined) {
      const put = await fetch(upload.url, {
        method: 'PUT',
        body: photo,
        headers: { 'content-type': photo.type },
        credentials: 'omit',
      }).catch(() => undefined);
      if (put === undefined || !put.ok) return setState({ error: put?.status === 413 ? 'too_large' : 'upload_failed' });
      const submitted = await submitRecognition({ data: { userId, id: recognition.id } });
      if (!submitted.ok) return setState({ error: submitted.error });
    }
    onStarted(recognition.id);
  }

  return (
    <section aria-labelledby="recognize-start" className={card}>
      <h2 id="recognize-start" className="sr-only">
        {m.recognition_title()}
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const text = form.get('text');
          const photo = form.get('photo');
          void start(
            typeof text === 'string' ? text.trim() : '',
            photo instanceof File && photo.size > 0 ? photo : undefined,
          );
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="recognize-text" className="text-small font-semibold">
            {m.recognition_text_label()}
          </label>
          <textarea
            id="recognize-text"
            name="text"
            rows={3}
            maxLength={AI_RECOGNITION_MAX_TEXT}
            aria-describedby="recognize-text-hint"
            className={`${controlClass} h-auto py-2`}
          />
          <p id="recognize-text-hint" className="text-small text-muted">
            {m.recognition_text_hint()}
          </p>
        </div>
        <Field label={m.recognition_photo_label()} name="photo" type="file" accept={PHOTO_TYPES.join(',')} />
        <div aria-live="polite">
          {state === 'sending' && <p role="status">{m.recognition_sending()}</p>}
          {typeof state === 'object' && <ErrorMessage error={state.error} />}
        </div>
        <div>
          <button type="submit" className={primaryButton} disabled={!hydrated || state === 'sending'}>
            {m.recognition_submit()}
          </button>
        </div>
      </form>
    </section>
  );
}

function Recognition({
  userId,
  id,
  target,
  onRestart,
}: Readonly<{
  userId: string;
  id: string;
  target: { date: string; meal: DiaryMeal };
  onRestart: () => void;
}>) {
  const queryClient = useQueryClient();
  const queryKey = ['recognition', userId, id];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getRecognition({ data: { userId, id }, signal }),
    refetchInterval: (q) => (q.state.data?.ok === true && q.state.data.data.status === 'pending' ? POLL_MS : false),
    refetchOnWindowFocus: false,
  });
  const [skipped, setSkipped] = useState(false);
  const restart = (
    <button type="button" className={secondaryButton} onClick={onRestart}>
      {m.recognition_start_again()}
    </button>
  );
  if (query.data === undefined) {
    if (!query.isError) return <p className="text-muted">{m.foods_loading()}</p>;
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorMessage error="unavailable" />
        {restart}
      </div>
    );
  }
  if (!query.data.ok)
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorMessage error={query.data.error} />
        {restart}
      </div>
    );
  const recognition = query.data.data;
  switch (stepOf(recognition, skipped)) {
    case 'working':
      return (
        <p role="status" className={`${box} p-4`}>
          {m.recognition_working()}
        </p>
      );
    case 'failed':
      return (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-danger">
            {['upload_missing', 'photo_missing', 'invalid_photo'].includes(recognition.error ?? '')
              ? m.recognition_photo_failed()
              : recognition.error === 'consent_required'
                ? m.recognition_ai_consent()
                : m.recognition_failed()}
          </p>
          {restart}
        </div>
      );
    case 'questions':
      return (
        <Questions
          userId={userId}
          recognition={recognition}
          onAnswered={(next) => queryClient.setQueryData(queryKey, { ok: true, data: next })}
          onSkip={() => setSkipped(true)}
        />
      );
    case 'review':
      return (
        <Review
          key={`${recognition.id}:${String(recognition.refined)}`}
          userId={userId}
          recognition={recognition}
          target={target}
        />
      );
  }
}

function Questions({
  userId,
  recognition,
  onAnswered,
  onSkip,
}: Readonly<{
  userId: string;
  recognition: AiRecognition;
  onAnswered: (recognition: AiRecognition) => void;
  onSkip: () => void;
}>) {
  const hydrated = useHydrated();
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const [state, setState] = useState<'idle' | 'sending' | { error: StartError }>('idle');
  async function submit() {
    const given = Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer }));
    setState('sending');
    const answered = await answerRecognition({ data: { userId, id: recognition.id, answers: given } });
    if (!answered.ok) return setState({ error: answered.error });
    onAnswered(answered.data);
  }
  return (
    <section aria-labelledby="recognize-questions" className={card}>
      <h2 id="recognize-questions" className="mb-1 text-lead font-bold">
        {m.recognition_questions_title()}
      </h2>
      <p className="mb-4 text-small text-muted">{m.recognition_questions_text()}</p>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {recognition.questions.map((question) => (
          <fieldset key={question.id} className="flex flex-col gap-2">
            <legend className="mb-2 font-semibold">{question.text}</legend>
            {question.options.map((option) => (
              <label key={option} className="flex min-h-11 items-center gap-3">
                <input
                  type="radio"
                  name={`question-${question.id}`}
                  value={option}
                  checked={answers[question.id] === option}
                  onChange={() => setAnswers({ ...answers, [question.id]: option })}
                />
                {option}
              </label>
            ))}
          </fieldset>
        ))}
        <div aria-live="polite">{typeof state === 'object' && <ErrorMessage error={state.error} />}</div>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            className={primaryButton}
            disabled={!hydrated || state === 'sending' || Object.keys(answers).length === 0}
          >
            {m.recognition_answer_submit()}
          </button>
          <button type="button" className={secondaryButton} disabled={state === 'sending'} onClick={onSkip}>
            {m.recognition_skip()}
          </button>
        </div>
      </form>
    </section>
  );
}

function Review({
  userId,
  recognition,
  target,
}: Readonly<{ userId: string; recognition: AiRecognition; target: { date: string; meal: DiaryMeal } }>) {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const write = useWrite(['diary', userId], `/nutrition/recognize?id=${recognition.id}`);
  const [drafts, setDrafts] = useState<ItemDraft[]>(() => initialDrafts(recognition.items));
  const [dishDrafts, setDishDrafts] = useState<DishDraft[]>(() => initialDishDrafts(recognition.dishes ?? []));
  const [meal, setMeal] = useState<DiaryMeal>(target.meal);
  // Fixed before the first write (and kept in this browser), so a retry or a reload can't send items elsewhere.
  const [destination, setDestination] = useState<Destination | undefined>(() => storedDestination(recognition.id));
  // One write attempt's id: reused only while its outcome is unknown, so a definite rejection isn't replayed.
  const attempt = useRef(crypto.randomUUID());
  const [state, setState] = useState<Status>('idle');
  // Items (and `dish:<id>`) in the diary after a partly failed save: locked and left out of the retry.
  const [savedNow, setSaved] = useState<ReadonlySet<string>>(new Set());
  // Dishes an earlier save wrote (its answer may have been lost before a reload): locked as they are.
  const written = useQuery({
    queryKey: ['recognition-written-dishes', userId, recognition.id, recognition.refined],
    queryFn: () => getWrittenDishes({ data: { userId, id: recognition.id } }),
    enabled: (recognition.dishes ?? []).length > 0,
    refetchOnWindowFocus: false,
  });
  // The save checks again on the server, so a failed lookup doesn't block it.
  const writtenKnown = (recognition.dishes ?? []).length === 0 || written.data !== undefined || written.isError;
  const saved: ReadonlySet<string> = new Set([...savedNow, ...(written.data?.ok === true ? written.data.data : [])]);
  const update = (id: string, change: Partial<ItemDraft>) =>
    setDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...change } : draft)));
  const updateDish = (id: string, change: Partial<DishDraft>) =>
    setDishDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...change } : draft)));

  const draftOf = new Map(drafts.map((draft) => [draft.id, draft]));
  const groups = groupItems(recognition);
  const dishes = groups.dishes.map(({ dish, items }) => ({
    dish,
    draft: dishDrafts.find((draft) => draft.id === dish.id)!,
    rows: items.map((item) => ({ item, draft: draftOf.get(item.id)! })),
  }));
  const loose = groups.loose.map((item) => ({ item, draft: draftOf.get(item.id)! }));
  const rowsKcal = (rows: readonly { item: AiRecognitionItem; draft: ItemDraft }[]) =>
    rows
      .filter(({ draft }) => draft.kept)
      .reduce((sum, { item, draft }) => {
        const amount = parseAmount(draft.amount);
        return sum + (amount === undefined ? 0 : (choiceKcal(item, draft.choice, amount) ?? 0));
      }, 0);
  const total =
    rowsKcal(loose) + dishes.reduce((sum, { draft, rows }) => sum + rowsKcal(rows) * (parseShare(draft.share) ?? 0), 0);

  /** The chosen food with all its values, `estimate`, or undefined if it couldn't be loaded. */
  async function foodOf(item: AiRecognitionItem, choice: Choice): Promise<LoggableFood | 'estimate' | undefined> {
    if (choice === 'estimate') return 'estimate';
    const match = catalogMatches(item)[choice];
    if (match === undefined || match.ref === null) return undefined;
    if (match.source === 'custom') {
      const foods = loaded(await queryClient.fetchQuery(customFoodsQuery(userId)));
      const food = foods?.items.find((candidate) => candidate.id === match.ref);
      return food && fromCustom(food);
    }
    if (match.source !== 'bls' && match.source !== 'off') return undefined;
    const food = loaded(await queryClient.fetchQuery(foodQuery(userId, getLocale(), match.source, match.ref)));
    return food && fromCatalog(food);
  }

  async function confirm() {
    const keptLoose = loose.filter(({ draft }) => draft.kept);
    const keptDishes = dishes
      .map((dish) => ({ ...dish, rows: dish.rows.filter(({ draft }) => draft.kept) }))
      .filter(({ rows }) => rows.length > 0);
    if (keptLoose.length + keptDishes.length === 0) return setState({ error: m.recognition_nothing() });
    if (
      [...keptLoose, ...keptDishes.flatMap(({ rows }) => rows)].some(
        ({ draft }) => parseAmount(draft.amount) === undefined,
      )
    )
      return setState({ error: m.recognition_invalid_amount() });
    if (keptDishes.some(({ dish, draft }) => !saved.has(`dish:${dish.id}`) && parseShare(draft.share) === undefined))
      return setState({ error: m.recognition_invalid_share() });
    setState('pending');
    const to = destination ?? { date: target.date, meal };
    storeDestination(recognition.id, to);
    setDestination(to);
    const entries = [];
    for (const { item, draft } of keptLoose.filter(({ item }) => !saved.has(item.id))) {
      const food = await foodOf(item, draft.choice).catch(() => undefined);
      if (food === undefined) return setState({ error: m.recognition_food_error() });
      entries.push({ itemId: item.id, entry: entryFor(to, recognition, item, parseAmount(draft.amount)!, food) });
    }
    const toSave = [];
    for (const { dish, draft, rows } of keptDishes.filter(({ dish }) => !saved.has(`dish:${dish.id}`))) {
      const ingredients = [];
      for (const { item, draft: itemDraft } of rows) {
        const food = await foodOf(item, itemDraft.choice).catch(() => undefined);
        if (food === undefined) return setState({ error: m.recognition_food_error() });
        ingredients.push(ingredientFor(recognition, item, parseAmount(itemDraft.amount)!, food));
      }
      toSave.push({
        dishId: dish.id,
        name: dish.name.slice(0, 200),
        fraction: parseShare(draft.share)!,
        recipe: draft.recipe,
        ingredients,
      });
    }
    // Everything kept is in the diary already (a reload after a save).
    if (entries.length === 0 && toSave.length === 0)
      return void navigate({ to: '/nutrition', search: { date: to.date } });
    // One push with an id per item and dish: nothing written before (a lost answer, a reload) is written twice.
    const result = await write(
      saveRecognitionEntries({
        data: { userId, id: recognition.id, attempt: attempt.current, target: to, entries, dishes: toSave },
      }),
    );
    if (result.ok || result.error !== 'unavailable') attempt.current = crypto.randomUUID();
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    const done = new Set([...saved, ...result.data.saved]);
    setSaved(done);
    if (result.data.error !== null)
      return setState({
        error: writeErrorText(result.data.error === 'consent_required' ? 'consent_required' : 'failed'),
      });
    void navigate({ to: '/nutrition', search: { date: to.date } });
  }

  return (
    <section aria-labelledby="recognize-review" className="flex flex-col gap-4">
      <div>
        <h2 id="recognize-review" className="text-lead font-bold">
          {m.recognition_review_title()}
        </h2>
        <p className="text-small text-muted">{m.recognition_review_text()}</p>
      </div>
      {dishes.length > 0 && (
        <ul className="flex flex-col gap-3">
          {dishes.map(({ dish, draft, rows }) => (
            <DishGroup
              key={dish.id}
              dish={dish}
              draft={draft}
              saved={saved.has(`dish:${dish.id}`)}
              onChange={(change) => updateDish(dish.id, change)}
            >
              {rows.map(({ item, draft: itemDraft }) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  draft={itemDraft}
                  saved={saved.has(`dish:${dish.id}`)}
                  nested
                  onChange={(change) => update(item.id, change)}
                />
              ))}
            </DishGroup>
          ))}
        </ul>
      )}
      {dishes.length > 0 && loose.length > 0 && <h3 className="font-bold">{m.recognition_other_items()}</h3>}
      {loose.length > 0 && (
        <ul className="flex flex-col gap-3">
          {loose.map(({ item, draft }) => (
            <ItemRow
              key={item.id}
              item={item}
              draft={draft}
              saved={saved.has(item.id)}
              onChange={(change) => update(item.id, change)}
            />
          ))}
        </ul>
      )}
      <div className={`${card} flex flex-col gap-4`}>
        <div className="max-w-xs">
          <Field
            label={m.diary_meal()}
            control={(id) => (
              <select
                id={id}
                value={destination?.meal ?? meal}
                className={selectControl}
                disabled={destination !== undefined}
                onChange={(event) => setMeal(event.target.value as DiaryMeal)}
              >
                {meals.map((value) => (
                  <option key={value} value={value}>
                    {mealName[value]()}
                  </option>
                ))}
              </select>
            )}
          />
        </div>
        <p className="font-semibold">{m.recognition_total({ kcal: kcal(Math.round(total)) })}</p>
        <div aria-live="polite">
          {typeof state === 'object' && (
            <p role="alert" className="text-danger">
              {state.error}
            </p>
          )}
        </div>
        <div>
          <button
            type="button"
            className={primaryButton}
            disabled={!hydrated || state === 'pending' || !writtenKnown}
            onClick={() => void confirm()}
          >
            {m.recognition_confirm()}
          </button>
        </div>
      </div>
    </section>
  );
}

/** A recognised dish (#612): the share eaten, whether to keep it as a recipe, and its ingredients below. */
function DishGroup({
  dish,
  draft,
  saved,
  onChange,
  children,
}: Readonly<{
  dish: AiRecognitionDish;
  draft: DishDraft;
  saved: boolean;
  onChange: (change: Partial<DishDraft>) => void;
  children: ReactNode;
}>) {
  return (
    <li className={card}>
      <fieldset disabled={saved} className="flex flex-col gap-3">
        <legend className="sr-only">{dish.name}</legend>
        <div>
          <p className="text-small font-semibold text-muted">{m.recognition_dish_label()}</p>
          <p className="text-lead font-bold" aria-hidden="true">
            {dish.name}
          </p>
          <p className="text-small text-muted">{m.recognition_dish_text()}</p>
        </div>
        <div className="grid items-end gap-3 sm:grid-cols-2">
          <Field
            label={m.recognition_dish_share()}
            type="number"
            inputMode="decimal"
            min={1}
            max={100}
            step="any"
            value={draft.share}
            onChange={(event) => onChange({ share: event.target.value })}
          />
          <label className="flex min-h-11 items-center gap-2 text-small">
            <input
              type="checkbox"
              checked={draft.recipe}
              onChange={(event) => onChange({ recipe: event.target.checked })}
            />
            {m.recognition_dish_recipe()}
          </label>
        </div>
        <ul className="flex flex-col divide-y divide-border">{children}</ul>
      </fieldset>
    </li>
  );
}

function ItemRow({
  item,
  draft,
  saved,
  nested = false,
  onChange,
}: Readonly<{
  item: AiRecognitionItem;
  draft: ItemDraft;
  saved: boolean;
  /** An ingredient inside a dish's card. */
  nested?: boolean;
  onChange: (change: Partial<ItemDraft>) => void;
}>) {
  const matches = catalogMatches(item);
  const amount = parseAmount(draft.amount);
  const unit = draft.choice === 'estimate' ? 'g' : (matches[draft.choice]?.basis ?? 'g');
  const estimateKcal = item.nutrients.energyKcal;
  return (
    <li className={nested ? 'py-3' : card}>
      <fieldset disabled={saved} className="flex flex-col gap-3">
        <legend className="sr-only">{item.name}</legend>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold" aria-hidden="true">
            {item.name}
          </span>
          <label className="flex min-h-11 items-center gap-2 text-small">
            <input
              type="checkbox"
              checked={draft.kept}
              onChange={(event) => onChange({ kept: event.target.checked })}
            />
            {m.recognition_include()}
          </label>
        </div>
        {draft.kept && (
          <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
            <Field
              label={m.recognition_food()}
              control={(id) => (
                <select
                  id={id}
                  value={String(draft.choice)}
                  className={selectControl}
                  onChange={(event) =>
                    onChange({ choice: event.target.value === 'estimate' ? 'estimate' : Number(event.target.value) })
                  }
                >
                  {matches.map((match, index) => (
                    <option key={`${match.source}:${match.ref ?? ''}`} value={index}>
                      {[
                        match.name,
                        match.brand,
                        match.energyKcal === null ? null : kcalPer100(match.energyKcal, match.basis),
                      ]
                        .filter((part) => part !== null)
                        .join(' · ')}
                    </option>
                  ))}
                  <option value="estimate">
                    {estimateKcal === null
                      ? m.recognition_estimate()
                      : m.recognition_estimate_option({ kcal: kcalPer100((estimateKcal * 100) / item.grams, 'g') })}
                  </option>
                </select>
              )}
            />
            <Field
              label={m.recognition_amount({ unit })}
              type="number"
              inputMode="decimal"
              min={0}
              max={10000}
              step="any"
              value={draft.amount}
              onChange={(event) => onChange({ amount: event.target.value })}
              hint={amount === undefined ? '' : kcal(choiceKcal(item, draft.choice, amount))}
            />
          </div>
        )}
      </fieldset>
    </li>
  );
}
