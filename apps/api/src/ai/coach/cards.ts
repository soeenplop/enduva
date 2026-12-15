// The cards of the nutrition tools (#86, ADR-0011; the strength tools' are in strength-cards.ts, the others' in
// endurance-cards.ts): an overview of the
// object a change left behind, built when the change is made and stored with it, so the thread shows it as it was then.
import type { CoachMacros, DiaryEntry, DiaryMeal, DiaryNutrients, Dish, Recipe } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { diaryEntryEntity } from '../../diary/entities.js';
import { resource } from '../../strength/synced-resource.js';
import { paceOrSpeed } from '../context/pace.js';
import type { SyncRow } from '../../sync/entity.js';
import type { CardBody } from './tool.js';

export type CardAction = 'created' | 'updated' | 'deleted';

type Nutrients = Partial<Record<keyof DiaryNutrients, number | null>>;

const round1 = (value: number | null | undefined) =>
  value === null || value === undefined ? null : Math.round(value * 10) / 10;

export const macros = (n: Nutrients): CoachMacros => ({
  energyKcal: round1(n.energyKcal),
  protein: round1(n.protein),
  carbohydrate: round1(n.carbohydrate),
  fat: round1(n.fat),
});

/** Sum per macro; null where no item has a value. */
function sumMacros(items: readonly CoachMacros[]): CoachMacros {
  const sum = (key: keyof CoachMacros) =>
    round1(items.reduce<number | null>((total, item) => (item[key] === null ? total : (total ?? 0) + item[key]), null));
  return { energyKcal: sum('energyKcal'), protein: sum('protein'), carbohydrate: sum('carbohydrate'), fat: sum('fat') };
}

/** The live entries of one meal, in the diary's order. */
export async function mealEntries(tx: Transaction, date: string, meal: DiaryMeal): Promise<DiaryEntry[]> {
  const { rows } = await tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from app.diary_entries t
        where t.date = ${date} and t.meal = ${meal} and t.deleted_at is null order by t.created_at, t.id`,
  );
  return rows.map(({ row }) => resource<DiaryEntry>(diaryEntryEntity, row));
}

const mealItem = (entry: DiaryEntry, changed: boolean, removed: boolean) => ({
  entryId: entry.id,
  name: entry.name,
  amount: entry.amount,
  amountUnit: entry.amountUnit,
  servingCount: entry.servingCount,
  servingUnit: entry.servingUnit,
  nutrients: macros(entry.nutrients),
  changed,
  removed,
});

/** A meal as the change left it: its live entries (`changed` marked) and the `removed` ones, with the live totals. */
export async function mealCard(
  tx: Transaction,
  action: CardAction,
  at: { date: string; meal: DiaryMeal },
  changed: readonly string[],
  removed: readonly DiaryEntry[] = [],
): Promise<CardBody> {
  const live = (await mealEntries(tx, at.date, at.meal)).map((e) => mealItem(e, changed.includes(e.id), false));
  return {
    kind: 'meal',
    action,
    meal: {
      date: at.date,
      meal: at.meal,
      items: [...live, ...removed.map((e) => mealItem(e, true, true))],
      totals: sumMacros(live.map((item) => item.nutrients)),
    },
  };
}

const ingredientsOf = (ingredients: Recipe['ingredients']) =>
  ingredients.map((i) => ({
    name: i.name,
    amount: i.amount,
    amountUnit: i.amountUnit,
    energyKcal: round1(i.nutrients.energyKcal),
  }));

export function recipeCard(action: CardAction, recipe: Recipe): CardBody {
  return {
    kind: 'recipe',
    action,
    recipe: {
      recipeId: recipe.id,
      name: recipe.name,
      servings: recipe.servings,
      totalGrams: recipe.totalGrams,
      ingredients: ingredientsOf(recipe.ingredients),
      nutrients: macros(recipe.nutrients),
    },
  };
}

/** What the model gets back from a write: what the change left, without the rest of the meal or the ingredients. */
export function changeSummary(card: CardBody) {
  const { action, meal, recipe, dish, workout, routine, plan, sessions, activity } = card;
  if (meal !== undefined)
    return {
      action,
      date: meal.date,
      meal: meal.meal,
      entries: meal.items
        .filter((item) => item.changed)
        .map(({ changed: _changed, removed: _removed, ...entry }) => entry),
      mealTotals: meal.totals,
    };
  if (recipe !== undefined) {
    const { ingredients, ...rest } = recipe;
    return { action, ...rest, ingredients: ingredients.length };
  }
  if (dish !== undefined) {
    const { ingredients, portions, ...rest } = dish;
    return { action, ...rest, ingredients: ingredients.length, portions: portions.length };
  }
  // Names and set counts, so the model sees what the change left of the list.
  const setsOf = (exercises: readonly { name: string | null; sets: readonly { count: number }[] }[]) =>
    exercises.map((e) => ({ name: e.name, sets: e.sets.reduce((sum, s) => sum + s.count, 0) }));
  if (workout !== undefined) return { action, ...workout, exercises: setsOf(workout.exercises) };
  if (routine !== undefined) return { action, ...routine, exercises: setsOf(routine.exercises) };
  if (plan !== undefined) {
    const { sessions: _sessions, ...rest } = plan;
    return { action, ...rest };
  }
  if (sessions !== undefined)
    return {
      action,
      planId: sessions.planId,
      sessions: sessions.sessions.map(({ sessionId: id, date, title, kind, status, change }) => ({
        id,
        date,
        title: title ?? kind,
        status,
        change,
      })),
    };
  if (activity === undefined) return { action };
  // The card keeps m/s for the apps; the model gets the pace (or a ride's km/h) it states (#665).
  const { speedMps, ...rest } = activity;
  return { action, ...rest, ...paceOrSpeed(activity.sport, speedMps) };
}

/** The live diary entries eating from a dish, oldest first. */
export async function dishPortions(tx: Transaction, dishId: string) {
  const { rows } = await tx.execute<{
    id: string;
    date: string;
    meal: string;
    fraction: number;
    kcal: number | null;
  }>(
    sql`select id, date::text, meal, dish_fraction::float8 as fraction, (nutrients->>'energyKcal')::float8 as kcal
        from app.diary_entries where dish_id = ${dishId} and deleted_at is null order by date, created_at, id`,
  );
  return rows.map((r) => ({
    entryId: r.id,
    date: r.date,
    meal: r.meal,
    fraction: r.fraction,
    energyKcal: round1(r.kcal),
  }));
}

export async function dishCard(tx: Transaction, action: CardAction, dish: Dish): Promise<CardBody> {
  return {
    kind: 'dish',
    action,
    dish: {
      dishId: dish.id,
      name: dish.name,
      cookedOn: dish.cookedOn,
      servings: dish.servings,
      totalGrams: dish.totalGrams,
      finished: dish.finished,
      remainingFraction: dish.remainingFraction,
      ingredients: ingredientsOf(dish.ingredients),
      nutrients: macros(dish.nutrients),
      portions: await dishPortions(tx, dish.id),
    },
  };
}
