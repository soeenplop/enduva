import type { DiaryMeal, Dish, DishIngredient } from '@enduva/api-client';
import { dishNutrients, type DishNutrients, scaleDishNutrients } from '@enduva/domain';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { parseQuantity } from './diary';
import { logRest } from './dishes.functions';
import { ConsentRequired, grams, kcal, rowLink, writeErrorText } from './DiaryUi';
import { IngredientPicker } from './IngredientPicker';
import { IngredientRecognition } from './IngredientRecognition';
import { leftoversQuery, loaded } from './queries';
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

const MAX_INGREDIENTS = 50;

/** The rows with new ingredients after them; at most 50, as the API allows, so a long recognition adds its first ones. */
export const withIngredients = (
  rows: readonly IngredientRow[],
  ingredients: readonly DishIngredient[],
): IngredientRow[] => [...rows, ...toRows(ingredients)].slice(0, MAX_INGREDIENTS);

/**
 * Ingredients with editable amounts, removable, and new ones as in the diary (#649): the catalog search or a barcode,
 * the user's own, recent and favourite foods, and AI recognition.
 */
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
  // The rows as they are when an addition lands: a recognition's lookups take a while, and the rows may change meanwhile.
  const current = useRef(rows);
  useEffect(() => {
    current.current = rows;
  }, [rows]);
  const add = (...ingredients: DishIngredient[]) => onChange(withIngredients(current.current, ingredients));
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
      {rows.length < MAX_INGREDIENTS && (
        <>
          <IngredientPicker userId={userId} onAdd={add} redirectTo={redirectTo} />
          <IngredientRecognition
            userId={userId}
            room={MAX_INGREDIENTS - rows.length}
            onAdd={(ingredients) => add(...ingredients)}
          />
        </>
      )}
    </section>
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
