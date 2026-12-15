import type { DiaryEntry, DiaryMeal } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { editedSnapshot, formatQuantityInput, meals, type Nutrients, parseQuantity } from '../nutrition/diary';
import { editEntry, removeEntry } from '../nutrition/diary.functions';
import { ConsentRequired, formatDay, mealName, ServingQuickPicks, writeErrorText } from '../nutrition/DiaryUi';
import { DishEntryForm } from '../nutrition/DishEntryForm';
import { EntryFoodHeader } from '../nutrition/EntryFood';
import { customFoodsQuery, diaryEntryQuery, foodQuery, loaded } from '../nutrition/queries';
import { formatAmount, servingName } from '../nutrition/ui';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { dangerButton } from '../strength/ui';

export const Route = createFileRoute('/nutrition/entries/$entryId')({
  head: () => ({ meta: [{ title: `${m.diary_edit_title()} · ${m.meta_title()}` }] }),
  component: EntryPage,
});

/**
 * Edits a diary entry: meal and amount of a food (the snapshot is recomputed from the food, or scaled if the food is
 * gone), or a quick-add's values.
 */
function EntryPage() {
  const { userId } = Route.useRouteContext();
  const { entryId } = Route.useParams();
  const query = useQuery(diaryEntryQuery(userId, entryId));
  useAccountGuard([query.data], `/nutrition/entries/${entryId}`);
  const entry = loaded(query.data);
  const back = (
    <Link
      to="/nutrition"
      search={entry === undefined ? {} : { date: entry.date }}
      className={`${secondaryButton} min-h-11 gap-2`}
    >
      <Icon name="arrowBack" size={18} />
      {m.diary_back()}
    </Link>
  );
  let body;
  if (query.isError) body = <LoadError message={m.diary_error()} onRetry={() => void query.refetch()} />;
  else if (query.data === 'consent_required') body = <ConsentRequired text={m.diary_consent()} />;
  else if (query.data === 'not_found') body = <p className={`${box} p-4 text-muted`}>{m.diary_entry_not_found()}</p>;
  else if (entry === undefined) body = <p className="text-muted">{m.foods_loading()}</p>;
  else
    body = (
      <>
        {/* No key on the version: a conflict's refetch keeps the draft and its notice, and the retry sends the new version. */}
        {entry.dishId && entry.dishFraction ? (
          <DishEntryForm userId={userId} entry={entry} />
        ) : (
          <>
            <EntryFoodHeader userId={userId} entry={entry} />
            <EntryForm userId={userId} entry={entry} />
          </>
        )}
        <DeleteEntry userId={userId} entry={entry} />
      </>
    );
  return (
    <>
      <PageHeader
        id="entry-title"
        title={entry?.name ?? (entry === undefined ? m.diary_edit_title() : m.diary_quick_add())}
        subtitle={entry === undefined ? undefined : formatDay(entry.date)}
        actions={back}
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">{body}</div>
    </>
  );
}

/**
 * The entry's food with its values per 100 g or ml, to recompute the snapshot. `settled` once known, or once it is
 * clear the food is gone or unreachable (then the snapshot is scaled instead).
 */
function useSourceFood(
  userId: string,
  entry: DiaryEntry,
): { per100: Partial<Nutrients> | undefined; settled: boolean } {
  const isCatalog = entry.foodSource === 'bls' || entry.foodSource === 'off';
  const isCustom = entry.foodSource === 'custom';
  const catalog = useQuery({
    ...foodQuery(userId, getLocale(), entry.foodSource === 'off' ? 'off' : 'bls', entry.foodRef ?? ''),
    enabled: isCatalog && entry.foodRef != null,
  });
  const custom = useQuery({ ...customFoodsQuery(userId), enabled: isCustom });
  if (isCatalog) {
    const food = loaded(catalog.data);
    return { per100: food?.nutrients, settled: !catalog.isPending };
  }
  if (isCustom) {
    const food = loaded(custom.data)?.items.find((f) => f.id === entry.foodRef);
    return { per100: food?.nutrients, settled: !custom.isPending };
  }
  return { per100: undefined, settled: true };
}

const num = (value: string) => (value.trim() === '' ? null : Number(value.replace(',', '.')));
const valueText = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

function EntryForm({ userId, entry }: Readonly<{ userId: string; entry: DiaryEntry }>) {
  const write = useWrite(['diary', userId], `/nutrition/entries/${entry.id}`);
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const isFood = entry.foodSource != null && entry.amount != null;
  const byServing = entry.servingUnit != null && entry.servingCount != null;
  const [meal, setMeal] = useState<DiaryMeal>(entry.meal);
  const [quantity, setQuantity] = useState(() => {
    const raw = byServing ? entry.servingCount : entry.amount;
    return raw == null ? '' : formatQuantityInput(raw);
  });
  const [name, setName] = useState(entry.name ?? '');
  const [macros, setMacros] = useState({
    energyKcal: valueText(entry.nutrients.energyKcal),
    protein: valueText(entry.nutrients.protein),
    carbohydrate: valueText(entry.nutrients.carbohydrate),
    fat: valueText(entry.nutrients.fat),
  });
  const [state, setState] = useState<Status>('idle');
  const source = useSourceFood(userId, entry);

  function payload() {
    const base = {
      date: entry.date,
      meal,
      foodSource: entry.foodSource ?? null,
      foodRef: entry.foodRef ?? null,
      amountUnit: entry.amountUnit ?? null,
      servingUnit: entry.servingUnit ?? null,
      source: entry.source,
    };
    if (isFood) {
      const count = parseQuantity(quantity);
      if (count === undefined || (byServing && count > 100)) return undefined;
      const oldAmount = entry.amount!;
      const amount = byServing
        ? count === entry.servingCount
          ? oldAmount
          : Math.round((oldAmount / entry.servingCount!) * count * 10) / 10
        : count;
      if (amount <= 0 || amount > 10_000) return undefined;
      return {
        ...base,
        name: entry.name ?? null,
        amount,
        servingCount: byServing ? count : null,
        nutrients: editedSnapshot(entry.nutrients, oldAmount, amount, source.per100),
      };
    }
    const values = Object.fromEntries(Object.entries(macros).map(([key, value]) => [key, num(value)]));
    if (
      values['energyKcal'] === null ||
      Object.values(values).some((v) => v !== null && (!Number.isFinite(v) || v < 0))
    )
      return undefined;
    return {
      ...base,
      name: name.trim() === '' ? null : name.trim().slice(0, 200),
      amount: entry.amount ?? null,
      servingCount: entry.servingCount ?? null,
      nutrients: { ...entry.nutrients, ...values },
    };
  }

  async function submit() {
    const data = payload();
    if (data === undefined) return setState({ error: isFood ? m.diary_amount_invalid() : m.diary_quick_add_invalid() });
    setState('pending');
    const result = await write(editEntry({ data: { userId, id: entry.id, version: entry.version, entry: data } }));
    if (result.ok) return void navigate({ to: '/nutrition', search: { date: entry.date } });
    setState({ error: writeErrorText(result.error) });
  }

  return (
    <section aria-labelledby="entry-form-title" className={card}>
      <h2 id="entry-form-title" className="mb-3 text-lead font-bold">
        {m.diary_edit_title()}
      </h2>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.diary_meal()}
          <select value={meal} className={selectControl} onChange={(e) => setMeal(e.target.value as DiaryMeal)}>
            {meals.map((value) => (
              <option key={value} value={value}>
                {mealName[value]()}
              </option>
            ))}
          </select>
        </label>
        {isFood ? (
          <label className="flex flex-col gap-1 text-small font-semibold">
            {byServing
              ? m.diary_servings_of({ serving: servingName[entry.servingUnit!]() })
              : entry.amountUnit === 'ml'
                ? m.diary_unit_ml()
                : m.diary_unit_g()}
            <input
              type="text"
              inputMode="decimal"
              autoComplete="off"
              required
              value={quantity}
              className={controlClass}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-small font-semibold">
              {m.diary_quick_add_name()}
              <input value={name} maxLength={200} className={controlClass} onChange={(e) => setName(e.target.value)} />
            </label>
            {(
              [
                ['energyKcal', m.diary_kcal_label()],
                ['protein', m.diary_protein_g()],
                ['carbohydrate', m.diary_carbs_g()],
                ['fat', m.diary_fat_g()],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex flex-col gap-1 text-small font-semibold">
                {label}
                <input
                  type="number"
                  min={0}
                  step="any"
                  required={key === 'energyKcal'}
                  value={macros[key]}
                  className={controlClass}
                  onChange={(e) => setMacros({ ...macros, [key]: e.target.value })}
                />
              </label>
            ))}
          </>
        )}
        {isFood && byServing && (
          <div className="sm:col-span-2">
            <ServingQuickPicks
              current={parseQuantity(quantity)}
              onSelect={(value) => setQuantity(formatQuantityInput(value))}
            />
          </div>
        )}
        {isFood && entry.nutrients.energyKcal != null && (
          <p className="text-small text-muted sm:col-span-2">
            {m.diary_entry_logged({
              amount: `${formatAmount(entry.amount!, 'g')} ${entry.amountUnit ?? 'g'}`,
              kcal: formatAmount(entry.nutrients.energyKcal, 'kcal'),
            })}
          </p>
        )}
        {typeof state === 'object' && (
          <p role="alert" className="text-danger sm:col-span-2">
            {state.error}
          </p>
        )}
        <div className="sm:col-span-2">
          <button
            type="submit"
            className={primaryButton}
            disabled={!hydrated || state === 'pending' || (isFood && !source.settled)}
          >
            {m.diary_save()}
          </button>
        </div>
      </form>
    </section>
  );
}

function DeleteEntry({ userId, entry }: Readonly<{ userId: string; entry: DiaryEntry }>) {
  const write = useWrite(['diary', userId], `/nutrition/entries/${entry.id}`);
  const navigate = useNavigate();
  const [state, setState] = useState<Status>('idle');
  async function remove() {
    setState('pending');
    const result = await write(removeEntry({ data: { userId, id: entry.id, version: entry.version } }));
    if (result.ok || result.error === 'not_found')
      return void navigate({ to: '/nutrition', search: { date: entry.date } });
    setState({ error: writeErrorText(result.error) });
  }
  return (
    <section aria-label={m.diary_delete()} className={`${box} flex flex-wrap items-center gap-3 border-danger p-4`}>
      <h2 className="flex-1 text-lead text-danger">{m.diary_delete()}</h2>
      {typeof state === 'object' && (
        <p role="alert" className="w-full text-danger">
          {state.error}
        </p>
      )}
      <button type="button" className={dangerButton} disabled={state === 'pending'} onClick={() => void remove()}>
        {m.strength_delete()}
      </button>
    </section>
  );
}
