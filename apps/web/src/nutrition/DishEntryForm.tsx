import type { DiaryEntry, DiaryMeal, Dish } from '@enduva/api-client';
import { portionAmount } from '@enduva/domain';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { LoadError, useAccountGuard } from '../activities/ui';
import { card, primaryButton, selectControl, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { meals } from './diary';
import { editEntry } from './diary.functions';
import { ConsentRequired, kcal, mealName, writeErrorText } from './DiaryUi';
import { fractionLabel, fromRows, IngredientEditor, toRows } from './Dishes';
import { editDish } from './dishes.functions';
import { dishQuery, loaded } from './queries';
import { type Status, useWrite } from './write';

type Props = Readonly<{ userId: string; entry: DiaryEntry }>;

export function DishEntryForm({ userId, entry }: Props) {
  const query = useQuery(dishQuery(userId, entry.dishId!));
  useAccountGuard([query.data], `/nutrition/entries/${entry.id}`);
  const dish = loaded(query.data);
  if (query.isError) return <LoadError message={m.diary_error()} onRetry={() => void query.refetch()} />;
  if (query.data === 'consent_required') return <ConsentRequired text={m.diary_consent()} />;
  // The cooked batch is gone: its ingredients can't be edited, but the portion's meal still can (#628).
  if (query.data === 'not_found') return <MealOnlyForm userId={userId} entry={entry} />;
  if (!dish) return <p>{m.foods_loading()}</p>;
  return <Editor key={entry.id} userId={userId} entry={entry} dish={dish} />;
}

/** The meal of an entry whose cooked batch was deleted; everything else stays as it is. */
function MealOnlyForm({ userId, entry }: Props) {
  const write = useWrite(['diary', userId], `/nutrition/entries/${entry.id}`);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [meal, setMeal] = useState<DiaryMeal>(entry.meal);
  const [state, setState] = useState<Status>('idle');
  const busy = state === 'pending';

  async function save() {
    if (busy) return;
    setState('pending');
    const result = await write(
      editEntry({ data: { userId, id: entry.id, version: entry.version, entry: { ...entryFields(entry), meal } } }),
    );
    if (!result.ok) return setState({ error: writeErrorText(result.error) });
    void navigate({ to: '/nutrition', search: { date: entry.date } });
  }
  return (
    <fieldset disabled={busy} className={`${card} flex min-w-0 flex-col gap-3`}>
      <p className="text-small text-muted">{m.dish_not_found()}</p>
      <MealSelect meal={meal} onChange={setMeal} />
      {typeof state === 'object' && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      <button type="button" className={primaryButton} disabled={!hydrated || busy} onClick={() => void save()}>
        {m.diary_save()}
      </button>
    </fieldset>
  );
}

function MealSelect({ meal, onChange }: Readonly<{ meal: DiaryMeal; onChange: (meal: DiaryMeal) => void }>) {
  return (
    <label className="flex flex-col gap-1 text-small font-semibold">
      {m.diary_meal()}
      <select value={meal} className={selectControl} onChange={(event) => onChange(event.target.value as DiaryMeal)}>
        {meals.map((value) => (
          <option key={value} value={value}>
            {mealName[value]()}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The entry's stored fields as an edit sends them back. */
const entryFields = (entry: DiaryEntry) => ({
  date: entry.date,
  meal: entry.meal,
  name: entry.name ?? null,
  source: entry.source,
  foodSource: null,
  foodRef: null,
  amount: entry.amount ?? null,
  amountUnit: entry.amountUnit ?? null,
  servingCount: entry.servingCount ?? null,
  servingUnit: entry.servingUnit ?? null,
  nutrients: entry.nutrients,
});

function Editor({ userId, entry, dish }: Props & { dish: Dish }) {
  const redirectTo = `/nutrition/entries/${entry.id}`;
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [rows, setRows] = useState(() => toRows(dish.ingredients));
  const [original, setOriginal] = useState(dish);
  const [initialEntry] = useState(entry);
  const [meal, setMeal] = useState<DiaryMeal>(entry.meal);
  const [state, setState] = useState<Status>('idle');
  const [pendingSnapshot, setPendingSnapshot] = useState(false);
  const ingredients = fromRows(rows);
  const dirty = JSON.stringify(ingredients) !== JSON.stringify(original.ingredients);
  const fraction = initialEntry.dishFraction!;
  const batch = ingredients?.length
    ? { ingredients, servings: original.servings ?? null, totalGrams: original.totalGrams ?? null }
    : undefined;
  const preview = batch && (dirty || pendingSnapshot) ? portionAmount(batch, fraction) : undefined;
  const busy = state === 'pending';

  async function save() {
    if (!batch || busy) return;
    if (entry.version !== initialEntry.version || original.version !== dish.version) {
      setState({ error: m.dish_entry_stale() });
      return;
    }
    setState('pending');
    let dishSaved = pendingSnapshot;
    if (dirty) {
      const result = await write(
        editDish({
          data: {
            userId,
            id: dish.id,
            version: original.version,
            dish: {
              ...batch,
              name: original.name,
              cookedOn: original.cookedOn,
              recipeId: original.recipeId ?? null,
              finished: original.finished ?? false,
            },
          },
        }),
      );
      if (!result.ok) return setState({ error: writeErrorText(result.error) });
      // If the second write fails, a retry only needs to refresh this portion.
      setOriginal(result.data);
      setPendingSnapshot(true);
      dishSaved = true;
    }
    const grams = preview ? preview.grams : entry.amount;
    const amount = grams != null && grams > 0 && grams <= 10000 ? grams : null;
    const result = await write(
      editEntry({
        data: {
          userId,
          id: entry.id,
          version: entry.version,
          entry: {
            ...entryFields(entry),
            meal,
            amount,
            amountUnit: amount === null ? null : 'g',
            nutrients: preview?.nutrients ?? entry.nutrients,
          },
        },
      }),
    );
    if (!result.ok) {
      if (!dishSaved) return setState({ error: writeErrorText(result.error) });
      // The batch is saved. A portion changed elsewhere stays as it is: the stale guard above refuses a retry, and a
      // reload starts from the saved batch with nothing to recalculate. Any other failure needs another save (#628).
      return setState({
        error:
          result.error === 'conflict'
            ? m.dish_entry_partial_reload()
            : `${m.dish_entry_partial()} ${writeErrorText(result.error)}`,
      });
    }
    void navigate({ to: '/nutrition', search: { date: entry.date } });
  }
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
      <div className={`${card} flex flex-col gap-3`}>
        <MealSelect meal={meal} onChange={setMeal} />
        <p className="text-small text-muted">{m.dish_entry_scope()}</p>
      </div>
      <IngredientEditor userId={userId} rows={rows} onChange={setRows} redirectTo={redirectTo} />
      <div className={`${card} flex flex-col gap-3`}>
        {batch ? (
          <p aria-live="polite">
            {m.dish_entry_portion({ share: fractionLabel(fraction) })} ·{' '}
            {kcal((preview?.nutrients ?? entry.nutrients).energyKcal ?? null)}
          </p>
        ) : (
          <p role="alert">{m.recipe_invalid()}</p>
        )}
        {typeof state === 'object' && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
        <button
          type="button"
          className={primaryButton}
          disabled={!hydrated || !batch || busy}
          onClick={() => void save()}
        >
          {m.diary_save()}
        </button>
      </div>
    </fieldset>
  );
}
