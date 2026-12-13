import type { DiaryMeal, Dish, DishIngredient } from '@enduva/api-client';
import { dishNutrients, type DishNutrients, scaleDishNutrients } from '@enduva/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { parseQuantity, snapshot } from './diary';
import { logRest } from './dishes.functions';
import { ConsentRequired, grams, kcal, rowLink, writeErrorText } from './DiaryUi';
import { customFoodsQuery, foodQuery, foodSearchQuery, leftoversQuery, loaded } from './queries';
import { formatAmount, formatServingCount } from './ui';
import { type Status, useWrite } from './write';

// Recipes and dishes on the web (task 3.9): the ingredient editor shared by the recipe form, an ad hoc dish and a dish
// adjusted while logging, the yield fields, and the leftovers with their one-action "add the rest". Totals use the
// same arithmetic as the API (packages/domain → dish.ts).

const COMMON_FRACTIONS: readonly (readonly [number, string])[] = [
  [1 / 8, '⅛'],
  [1 / 4, '¼'],
  [1 / 3, '⅓'],
  [1 / 2, '½'],
  [2 / 3, '⅔'],
  [3 / 4, '¾'],
  [1, '1'],
];

/** A share of a dish as "¾" when it is close to a common fraction, else as a percentage. */
export function fractionLabel(fraction: number): string {
  const common = COMMON_FRACTIONS.find(([value]) => Math.abs(value - fraction) < 0.02);
  if (common !== undefined) return common[1];
  return new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(fraction);
}

/** One ingredient row being edited: the snapshot it started from, and the amount typed. */
export interface IngredientRow {
  readonly key: string;
  readonly base: DishIngredient;
  readonly amount: string;
}

let nextKey = 0;
export const toRows = (ingredients: readonly DishIngredient[]): IngredientRow[] =>
  ingredients.map((base) => ({ key: `i${nextKey++}`, base, amount: String(base.amount) }));

/**
 * The rows as ingredients: a changed amount scales the row's starting snapshot (its food may have changed since);
 * undefined while an amount is invalid.
 */
export function fromRows(rows: readonly IngredientRow[]): DishIngredient[] | undefined {
  const out: DishIngredient[] = [];
  for (const row of rows) {
    const amount = parseQuantity(row.amount);
    if (amount === undefined || amount > 10_000) return undefined;
    out.push(
      amount === row.base.amount
        ? row.base
        : { ...row.base, amount, nutrients: scaleDishNutrients(row.base.nutrients, amount / row.base.amount) },
    );
  }
  return out;
}

/** The yield as typed: servings and/or total cooked grams, both optional. */
export interface YieldDraft {
  readonly servings: string;
  readonly totalGrams: string;
}

export const yieldDraft = (servings: number | null | undefined, totalGrams: number | null | undefined): YieldDraft => ({
  servings: servings == null ? '' : String(servings),
  totalGrams: totalGrams == null ? '' : String(totalGrams),
});

/** The parsed yield, or undefined while a value is out of range. */
export function parseYield(draft: YieldDraft): { servings: number | null; totalGrams: number | null } | undefined {
  const servings = draft.servings.trim() === '' ? null : parseQuantity(draft.servings);
  const totalGrams = draft.totalGrams.trim() === '' ? null : parseQuantity(draft.totalGrams);
  if (servings === undefined || totalGrams === undefined) return undefined;
  if (servings !== null && servings > 100) return undefined;
  if (totalGrams !== null && totalGrams > 50_000) return undefined;
  return { servings, totalGrams };
}

export function YieldFields({
  value,
  onChange,
}: Readonly<{ value: YieldDraft; onChange: (next: YieldDraft) => void }>) {
  const field = 'flex flex-col gap-1 text-small font-semibold';
  return (
    <>
      <label className={field}>
        {m.recipe_servings()}
        <input
          inputMode="decimal"
          autoComplete="off"
          value={value.servings}
          className={controlClass}
          onChange={(e) => onChange({ ...value, servings: e.target.value })}
        />
      </label>
      <label className={field}>
        {m.recipe_total_grams()}
        <input
          inputMode="decimal"
          autoComplete="off"
          value={value.totalGrams}
          className={controlClass}
          onChange={(e) => onChange({ ...value, totalGrams: e.target.value })}
        />
      </label>
    </>
  );
}

/** The batch's totals, and one serving's when the yield has servings. */
export function NutrientSummary({
  ingredients,
  servings,
}: Readonly<{ ingredients: readonly DishIngredient[]; servings: number | null }>) {
  const total = dishNutrients({ ingredients });
  const rows = (n: DishNutrients) =>
    `${kcal(n.energyKcal)} · ${m.recipe_macros({ protein: grams(n.protein), carbs: grams(n.carbohydrate), fat: grams(n.fat) })}`;
  return (
    <dl className="grid gap-1 text-small" data-dish-totals>
      <div className="flex flex-wrap gap-2">
        <dt className="font-semibold">{m.recipe_total()}</dt>
        <dd className="tabular-nums">{rows(total)}</dd>
      </div>
      {servings !== null && servings > 0 && (
        <div className="flex flex-wrap gap-2">
          <dt className="font-semibold">{m.recipe_per_serving()}</dt>
          <dd className="tabular-nums">{rows(scaleDishNutrients(total, 1 / servings))}</dd>
        </div>
      )}
    </dl>
  );
}

/** Ingredients with editable amounts, removable, and new ones from the catalog search or the user's own foods. */
export function IngredientEditor({
  userId,
  rows,
  onChange,
  redirectTo,
}: Readonly<{
  userId: string;
  rows: readonly IngredientRow[];
  onChange: (rows: IngredientRow[]) => void;
  redirectTo: string;
}>) {
  const add = (ingredient: DishIngredient) => onChange([...rows, ...toRows([ingredient])]);
  return (
    <section aria-labelledby="ingredients-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="ingredients-title" className="text-lead font-bold">
        {m.recipe_ingredients()}
      </h2>
      {rows.length === 0 ? (
        <p className="text-small text-muted">{m.recipe_ingredients_empty()}</p>
      ) : (
        <ul aria-label={m.recipe_ingredients()} className="divide-y divide-border">
          {rows.map((row) => (
            <li key={row.key} className="flex flex-wrap items-center gap-3 py-2" data-ingredient={row.base.name}>
              <span className="min-w-0 flex-1 truncate font-semibold">{row.base.name}</span>
              <label className="flex items-center gap-2 text-small">
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  value={row.amount}
                  aria-label={m.recipe_ingredient_amount({ name: row.base.name })}
                  className={`${controlClass} w-24`}
                  onChange={(e) =>
                    onChange(rows.map((r) => (r.key === row.key ? { ...r, amount: e.target.value } : r)))
                  }
                />
                {row.base.amountUnit}
              </label>
              <button
                type="button"
                className={`${secondaryButton} size-11 p-0`}
                aria-label={m.recipe_ingredient_remove({ name: row.base.name })}
                onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
              >
                <Icon name="delete" size={18} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {rows.length < 50 && <IngredientPicker userId={userId} onAdd={add} redirectTo={redirectTo} />}
    </section>
  );
}

const DEFAULT_AMOUNT = 100;

/** Search the catalog and the user's own foods; a hit is added with 100 g or ml, to change in its row. */
function IngredientPicker({
  userId,
  onAdd,
  redirectTo,
}: Readonly<{ userId: string; onAdd: (ingredient: DishIngredient) => void; redirectTo: string }>) {
  const hydrated = useHydrated();
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string>();
  const queryClient = useQueryClient();
  const search = useQuery({ ...foodSearchQuery(userId, getLocale(), q), enabled: q !== '' });
  const custom = useQuery({ ...customFoodsQuery(userId), enabled: q !== '' });
  useAccountGuard([search.data, custom.data], redirectTo);
  const needle = q.toLocaleLowerCase();
  const own = (loaded(custom.data)?.items ?? []).filter((f) => f.name.toLocaleLowerCase().includes(needle)).slice(0, 5);
  const hits = loaded(search.data)?.items ?? [];

  async function addCatalog(source: 'bls' | 'off', ref: string) {
    setError(undefined);
    const food = loaded(await queryClient.fetchQuery(foodQuery(userId, getLocale(), source, ref)).catch(() => null));
    if (food === undefined) return setError(m.food_error());
    onAdd({
      foodSource: food.source,
      foodRef: food.ref,
      name: food.name.slice(0, 200),
      amount: DEFAULT_AMOUNT,
      amountUnit: food.basis,
      nutrients: snapshot(food.nutrients, DEFAULT_AMOUNT),
    });
    setQ('');
    setDraft('');
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Not a <form>: the picker sits inside the recipe or dish form, and forms can't nest. */}
      <div role="search" aria-label={m.recipe_ingredient_search()} className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
          {m.recipe_ingredient_add()}
          <input
            type="search"
            value={draft}
            className={controlClass}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              setQ(draft.trim().slice(0, 100));
            }}
          />
        </label>
        <button
          type="button"
          className={`${secondaryButton} h-11`}
          disabled={!hydrated}
          onClick={() => setQ(draft.trim().slice(0, 100))}
        >
          {m.foods_search_submit()}
        </button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      {q !== '' && (
        <ul aria-label={m.recipe_ingredient_results()} className={`${box} divide-y divide-border`}>
          {own.map((food) => (
            <li key={`custom:${food.id}`}>
              <button
                type="button"
                className={`${rowLink} w-full text-left`}
                onClick={() => {
                  onAdd({
                    foodSource: 'custom',
                    foodRef: food.id,
                    name: food.name,
                    amount: DEFAULT_AMOUNT,
                    amountUnit: food.basis,
                    nutrients: snapshot(food.nutrients, DEFAULT_AMOUNT),
                  });
                  setQ('');
                  setDraft('');
                }}
              >
                <span className="truncate font-semibold">{food.name}</span>
                <span className="text-small text-muted">{m.custom_foods_title()}</span>
              </button>
            </li>
          ))}
          {hits.map((food) => (
            <li key={`${food.source}:${food.ref}`}>
              <button
                type="button"
                className={`${rowLink} w-full text-left`}
                onClick={() => void addCatalog(food.source, food.ref)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold">{food.name}</span>
                  {food.brand !== null && <span className="truncate text-small text-muted">{food.brand}</span>}
                </span>
              </button>
            </li>
          ))}
          {search.isFetching && <li className="p-3 text-small text-muted">{m.foods_loading()}</li>}
          {!search.isFetching && hits.length === 0 && own.length === 0 && (
            <li className="p-3 text-small text-muted">{m.foods_empty()}</li>
          )}
        </ul>
      )}
    </div>
  );
}

/** "¼ left · 1 serving · 400 g" for a dish. */
export function remainderText(dish: Dish): string {
  const left = dish.remainingFraction;
  const parts: string[] = [m.dish_left({ fraction: fractionLabel(left) })];
  if (dish.servings != null) {
    const servings = Math.round(dish.servings * left * 100) / 100;
    parts.push(servings === 1 ? m.dish_servings_one() : m.dish_servings({ count: formatServingCount(servings) }));
  }
  const weight = dish.totalGrams ?? dish.ingredients.reduce((sum, i) => sum + i.amount, 0);
  if (weight > 0) parts.push(`${formatAmount(weight * left, 'g')} g`);
  return parts.join(' · ');
}

/** Dishes with something left; "add the rest" logs it into the target meal with one action. */
export function Leftovers({
  userId,
  target,
  redirectTo,
}: Readonly<{ userId: string; target: { date: string; meal: DiaryMeal }; redirectTo: string }>) {
  const query = useQuery(leftoversQuery(userId));
  useAccountGuard([query.data], redirectTo);
  if (query.data === 'consent_required') return <ConsentRequired text={m.diary_consent()} />;
  if (query.isError) return <LoadError message={m.dish_leftovers_error()} onRetry={() => void query.refetch()} />;
  const items = loaded(query.data)?.items;
  if (items === undefined || items.length === 0) return null;
  return (
    <section aria-labelledby="leftovers-title" className="flex flex-col gap-2">
      <h2 id="leftovers-title" className="text-lead font-bold">
        {m.dish_leftovers()}
      </h2>
      <ul className={`${box} divide-y divide-border`}>
        {items.map((dish) => (
          <LeftoverRow key={dish.id} userId={userId} dish={dish} target={target} redirectTo={redirectTo} />
        ))}
      </ul>
    </section>
  );
}

function LeftoverRow({
  userId,
  dish,
  target,
  redirectTo,
}: Readonly<{ userId: string; dish: Dish; target: { date: string; meal: DiaryMeal }; redirectTo: string }>) {
  const write = useWrite(['diary', userId], redirectTo);
  const navigate = useNavigate();
  const [state, setState] = useState<Status>('idle');
  async function addRest() {
    setState('pending');
    const result = await write(logRest({ data: { userId, id: dish.id, target } }));
    if (result.ok) return void navigate({ to: '/nutrition', search: { date: target.date } });
    setState({ error: writeErrorText(result.error) });
  }
  return (
    <li className="flex flex-wrap items-center gap-3 pr-3" data-leftover={dish.id}>
      <Link
        to="/nutrition/dishes/$dishId"
        params={{ dishId: dish.id }}
        search={target}
        className={`${rowLink} min-w-0 flex-1`}
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{dish.name}</span>
          <span className="truncate text-small text-muted">{remainderText(dish)}</span>
        </span>
      </Link>
      <button
        type="button"
        className={`${secondaryButton} min-h-11`}
        disabled={state === 'pending'}
        aria-label={m.dish_add_rest_named({ name: dish.name })}
        onClick={() => void addRest()}
      >
        {m.dish_add_rest()}
      </button>
      {typeof state === 'object' && (
        <p role="alert" className="w-full px-4 pb-2 text-small text-danger">
          {state.error}
        </p>
      )}
    </li>
  );
}
