import type { AiRecognition, AiRecognitionDish, AiRecognitionItem, DiaryMeal } from '@enduva/api-client';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useRef, useState } from 'react';
import { card, Field, primaryButton, selectControl, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { fromCatalog, fromCustom, type LoggableFood, meals } from './diary';
import { kcal, mealName, writeErrorText } from './DiaryUi';
import { customFoodsQuery, foodQuery, loaded } from './queries';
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
  storeDestination,
  storedDestination,
} from './recognition';
import { getWrittenDishes, saveRecognitionEntries } from './recognition.functions';
import { kcalPer100 } from './ui';
import { type Status, useWrite } from './write';

// The review of a recognition (task 3.8c): the items to keep, with their food and amount. The diary's review writes
// entries and dishes; the ingredient editor (#649) reuses the item rows and the food lookup.

/** The chosen food of a reviewed item with all its values, `estimate`, or undefined if it couldn't be loaded. */
export async function recognisedFood(
  queryClient: QueryClient,
  userId: string,
  item: AiRecognitionItem,
  choice: Choice,
): Promise<LoggableFood | 'estimate' | undefined> {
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

export function Review({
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

  const foodOf = (item: AiRecognitionItem, choice: Choice) => recognisedFood(queryClient, userId, item, choice);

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

export function ItemRow({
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
