// The coach's nutrition tools (#86 phase 1, ADR-0011): read the diary and targets, foods, recipes and dishes, and change
// the diary, recipes and dishes.
// They need the AI nutrition consent besides the chat's own. Writes go through the same helpers and checks as the
// REST endpoints (task 3.9), log entries as `ai_text`, and report a change with a card.
import {
  type DiaryEntry,
  type DiaryEntryData,
  type DiaryNutrients,
  type DishData,
  type DishIngredient,
  type Recipe,
  type RecipeData,
} from '@enduva/contracts';
import {
  type DishPortion,
  portionAmount,
  portionFraction,
  remainingFraction,
  scaleDishNutrients,
  shareToLog,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { diaryEntryEntity, dishEntity, recipeEntity } from '../../diary/entities.js';
import {
  dishView,
  eatenShares,
  eatFromDish,
  listDishes,
  lockLive,
  presentDish,
  presentRecipe,
} from '../../diary/dishes.controller.js';
import { FOOD_DATASETS, searchTermOf } from '../../foods/datasets.js';
import { ProblemException } from '../../problem/problem.js';
import { create, resource, write } from '../../strength/synced-resource.js';
import { type SyncEntity, type SyncRow, tableOf } from '../../sync/entity.js';
import { nutritionTargetsOn } from '../../nutrition/targets.js';
import { type LoggedDay, loggedDays } from '../context/nutrition.js';
import { matchingFoods } from '../nutrition/matching.js';
import { changeSummary, dishCard, dishPortions, macros, mealCard, mealEntries, recipeCard } from './cards.js';
import { changedRow } from './changes.js';
import { addDays, bounded, date, daysBetween, id } from './results.js';
import { type CoachTool, defineTool, type ToolContext, ToolInputError } from './tool.js';

const FOOD_RESULTS = 8;
const RECIPE_RESULTS = 50;
const DISH_RESULTS = 30;
/** Diary entries, or portions of a dish, in one result. */
export const ENTRY_RESULTS = 50;
/** Days of nutrition totals at a time. */
export const NUTRITION_RANGE_DAYS = 31;

const meal = z.enum(['breakfast', 'lunch', 'dinner', 'snack']);
const amount = z.number().gt(0).max(10_000).describe('Grams, or millilitres for liquids');
const FoodRef = z
  .object({ source: z.enum(['bls', 'off', 'custom']), ref: z.string().min(1).max(64) })
  .describe('A food from search_foods');
const Estimate = z
  .object({
    energyKcal: z.number().min(0).max(100_000),
    protein: z.number().min(0).max(10_000).nullable(),
    carbohydrate: z.number().min(0).max(10_000).nullable(),
    fat: z.number().min(0).max(10_000).nullable(),
  })
  .describe('Your estimate of the nutrients of this amount, when no food fits');
const IngredientInput = z
  .object({
    existing: z
      .int()
      .min(0)
      .optional()
      .describe('Index of an ingredient the recipe or dish has now, to keep it (rescaled to `amount` if given)'),
    food: FoodRef.optional(),
    name: z.string().trim().min(1).max(200).optional().describe('Defaults to the food’s name'),
    amount: amount.optional(),
    estimate: Estimate.optional(),
  })
  .describe('One of: `existing`, `food` with `amount`, or `name` with `amount` and `estimate`');
const Ingredients = z.array(IngredientInput).min(1).max(50).describe('The complete new list, in order');
const yieldServings = z.number().gt(0).max(100).nullable().optional().describe('How many servings it makes');
const yieldGrams = z.number().gt(0).max(50_000).nullable().optional().describe('The total cooked weight in g');

const emptyNutrients = (): DiaryNutrients => ({
  energyKcal: null,
  energyKj: null,
  protein: null,
  fat: null,
  saturatedFat: null,
  carbohydrate: null,
  sugar: null,
  fibre: null,
  salt: null,
  water: null,
  alcohol: null,
});

const estimated = (e: z.output<typeof Estimate>): DiaryNutrients => ({ ...emptyNutrients(), ...e });

/** A food's name, basis and nutrients per 100 g/ml: a catalog food, or one of the user's custom foods. */
async function findFood(ctx: ToolContext, food: z.output<typeof FoodRef>) {
  if (food.source === 'custom') {
    if (!z.uuid().safeParse(food.ref).success) throw new ToolInputError('Unknown food');
    const { rows } = await ctx.tx.execute<{ name: string; basis: 'g' | 'ml'; nutrients: DiaryNutrients }>(
      sql`select name, basis, nutrients from app.custom_foods where id = ${food.ref} and deleted_at is null`,
    );
    if (rows[0] === undefined) throw new ToolInputError('Unknown food');
    return rows[0];
  }
  const found = await FOOD_DATASETS[food.source].find(ctx.catalog ?? ctx.tx, food.ref, sql`${ctx.locale}::text`);
  if (found === undefined) throw new ToolInputError('Unknown food');
  return { name: found.name, basis: found.basis, nutrients: found.nutrients };
}

/** The new ingredient list, from the model's input and the current one (for `existing`). */
async function ingredientsOf(
  ctx: ToolContext,
  input: z.output<typeof Ingredients>,
  current: readonly DishIngredient[] = [],
): Promise<DishIngredient[]> {
  const result: DishIngredient[] = [];
  for (const item of input) {
    if (item.existing !== undefined) {
      const base = current[item.existing];
      if (base === undefined) throw new ToolInputError(`No ingredient at index ${item.existing}`);
      const to = item.amount ?? base.amount;
      result.push({
        ...base,
        name: item.name ?? base.name,
        amount: to,
        nutrients: scaleDishNutrients(base.nutrients, to / base.amount),
      });
    } else if (item.food !== undefined) {
      if (item.amount === undefined) throw new ToolInputError('A food ingredient needs an amount');
      const food = await findFood(ctx, item.food);
      result.push({
        foodSource: item.food.source,
        foodRef: item.food.ref,
        name: (item.name ?? food.name).slice(0, 200),
        amount: item.amount,
        amountUnit: food.basis,
        nutrients: scaleDishNutrients(food.nutrients, item.amount / 100),
      });
    } else if (item.name !== undefined && item.amount !== undefined && item.estimate !== undefined) {
      result.push({
        foodSource: null,
        foodRef: null,
        name: item.name,
        amount: item.amount,
        amountUnit: 'g',
        nutrients: estimated(item.estimate),
      });
    } else
      throw new ToolInputError(
        'Each ingredient needs `existing`, `food` with `amount`, or `name`, `amount` and `estimate`',
      );
  }
  return result;
}

/** A live row of the user, locked, after the sync lock; `404` (as an input error) otherwise. */
async function lockRow(ctx: ToolContext, entity: SyncEntity, rowId: string): Promise<SyncRow> {
  await ctx.tx.execute(sql`select app.sync_begin()`);
  const { rows } = await ctx.tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${tableOf(entity)} t where t.id = ${rowId} and t.deleted_at is null for update`,
  );
  if (rows[0] === undefined) throw new ToolInputError(`No such ${entity.name.replace('_', ' ')}`);
  return rows[0].row;
}

/**
 * Replaces a live row's payload. The health-data consent needs no check here: the turn's egress gate holds it (locked)
 * until the turn ends.
 */
async function replaceRow(ctx: ToolContext, entity: SyncEntity, rowId: string, data: unknown): Promise<SyncRow> {
  const parsed = entity.payload.safeParse(data);
  if (!parsed.success)
    throw new ToolInputError(`Invalid ${entity.name.replace('_', ' ')}: ${parsed.error.issues[0]?.message ?? ''}`);
  const set = Object.entries(entity.columns).map(
    ([field, column]) => sql`${sql.identifier(column)} = ${parsed.data[field] ?? null}`,
  );
  return (await write(
    ctx.tx,
    sql`update ${tableOf(entity)} t set ${sql.join(set, sql`, `)} where t.id = ${rowId} returning to_jsonb(t) as row`,
  ))!;
}

/** Creates a row, turning a refused payload into an input error. */
async function createRow(ctx: ToolContext, entity: SyncEntity, data: unknown): Promise<SyncRow> {
  const parsed = entity.payload.safeParse(data);
  if (!parsed.success)
    throw new ToolInputError(`Invalid ${entity.name.replace('_', ' ')}: ${parsed.error.issues[0]?.message ?? ''}`);
  return create(ctx.tx, entity, data);
}

const entryView = (e: DiaryEntry) => ({
  id: e.id,
  meal: e.meal,
  name: e.name,
  amount: e.amount,
  amountUnit: e.amountUnit,
  servingCount: e.servingCount,
  servingUnit: e.servingUnit,
  nutrients: macros(e.nutrients),
  ...(e.dishId === null ? {} : { dishId: e.dishId, dishFraction: e.dishFraction }),
});

const recipeView = (r: Pick<Recipe, 'id' | 'name' | 'servings' | 'totalGrams' | 'ingredients' | 'nutrients'>) => ({
  id: r.id,
  name: r.name,
  servings: r.servings,
  totalGrams: r.totalGrams,
  ingredients: r.ingredients.map((i, index) => ({
    index,
    name: i.name,
    amount: i.amount,
    amountUnit: i.amountUnit,
    nutrients: macros(i.nutrients),
  })),
  nutrients: macros(r.nutrients),
});

// Reads ----------------------------------------------------------------------------------------------------------------

const getDiaryDay = defineTool({
  name: 'get_diary_day',
  description:
    'The user’s diary of one day: the entries with id, meal, amount and nutrients (energyKcal; protein, carbohydrate and fat in g), and the totals of all entries. Use get_nutrition_days for targets and what is left.',
  consent: 'ai_nutrition',
  input: z.object({ date }),
  run: async (ctx, input) => {
    const entries: DiaryEntry[] = [];
    for (const m of meal.options) entries.push(...(await mealEntries(ctx.tx, input.date, m)));
    const totals = macros(
      Object.fromEntries(
        (['energyKcal', 'protein', 'carbohydrate', 'fat'] as const).map((key) => [
          key,
          entries.reduce<number | null>(
            (sum, e) => (e.nutrients[key] === null ? sum : (sum ?? 0) + e.nutrients[key]),
            null,
          ),
        ]),
      ),
    );
    const { items, truncated } = bounded(entries.map(entryView), ENTRY_RESULTS);
    return { date: input.date, entries: items, totals, truncated };
  },
});

const dayTotals = (day: Pick<LoggedDay, 'kcal' | 'protein' | 'carbs' | 'fat'>) =>
  macros({ energyKcal: day.kcal, protein: day.protein, carbohydrate: day.carbs, fat: day.fat });

const getNutritionDays = defineTool({
  name: 'get_nutrition_days',
  description: `Nutrition per day for one day (from = to) or a range of at most ${NUTRITION_RANGE_DAYS} days: the day’s target, what is logged and what is left of the target (negative: over it), in energyKcal and in g of protein, carbohydrate and fat, with the number of entries and meals logged, and the average of the days with an entry. \`unknown\` names nutrients that some of the day’s entries don’t have: then more was eaten than logged, and less is left. Without a target, \`missingForTarget\` names what the user hasn’t entered.`,
  consent: 'ai_nutrition',
  input: z.object({ from: date, to: date }),
  run: async (ctx, input) => {
    const count = daysBetween(input.from, input.to, NUTRITION_RANGE_DAYS);
    const logged = await loggedDays(ctx.tx, { day: input.to, days: count });
    const days: object[] = [];
    for (let i = 0; i < count; i++) {
      const day = addDays(input.from, i);
      const row = logged.find((l) => l.date === day);
      const eaten = { kcal: row?.kcal ?? 0, protein: row?.protein ?? 0, carbs: row?.carbs ?? 0, fat: row?.fat ?? 0 };
      const targets = await nutritionTargetsOn(ctx.tx, day);
      const target = targets.target;
      days.push({
        date: day,
        mealsLogged: row?.meals ?? 0,
        entries: row?.entries ?? 0,
        logged: dayTotals(eaten),
        ...(row === undefined || row.unknown.length === 0 ? {} : { unknown: row.unknown }),
        target:
          target === undefined
            ? null
            : dayTotals({
                kcal: target.totalKcal,
                protein: target.proteinG,
                carbs: target.carbsG,
                fat: target.fatG,
              }),
        left:
          target === undefined
            ? null
            : dayTotals({
                kcal: target.totalKcal - eaten.kcal,
                protein: target.proteinG - eaten.protein,
                carbs: target.carbsG - eaten.carbs,
                fat: target.fatG - eaten.fat,
              }),
        ...(target === undefined ? { missingForTarget: targets.missing } : {}),
      });
    }
    const mean = (key: 'kcal' | 'protein' | 'carbs' | 'fat') =>
      logged.reduce((sum, day) => sum + day[key], 0) / logged.length;
    return {
      days,
      averageOfLoggedDays:
        logged.length === 0
          ? null
          : {
              days: logged.length,
              ...dayTotals({ kcal: mean('kcal'), protein: mean('protein'), carbs: mean('carbs'), fat: mean('fat') }),
            },
    };
  },
});

const searchFoods = defineTool({
  name: 'search_foods',
  description:
    'Searches the food catalog and the user’s own foods by name. Nutrients are per 100 g (or 100 ml when basis is ml).',
  consent: 'ai_nutrition',
  input: z.object({ query: z.string().trim().min(1).max(100).describe('A food name, in the user’s language') }),
  run: async (ctx, input) => {
    const foods = await matchingFoods(ctx.tx, searchTermOf(input.query), sql`${ctx.locale}::text`, ctx.catalog);
    return {
      foods: foods.slice(0, FOOD_RESULTS).map((f) => ({
        source: f.source,
        ref: f.ref,
        name: f.name,
        brand: f.brand,
        basis: f.basis,
        per100: macros(f),
      })),
    };
  },
});

const listRecipes = defineTool({
  name: 'list_recipes',
  description: 'The user’s recipes, by name, optionally filtered by a part of the name.',
  consent: 'ai_nutrition',
  input: z.object({ query: z.string().trim().max(100).optional() }),
  run: async (ctx, input) => {
    const { rows } = await ctx.tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.recipes t
          where t.deleted_at is null and strpos(lower(t.name), lower(${input.query ?? ''})) > 0
          order by lower(t.name), t.id limit ${RECIPE_RESULTS + 1}`,
    );
    const recipes: object[] = [];
    for (const { row } of rows) {
      const r = await presentRecipe(ctx.tx, row);
      recipes.push({
        id: r.id,
        name: r.name,
        servings: r.servings,
        totalGrams: r.totalGrams,
        nutrients: macros(r.nutrients),
      });
    }
    const { items, truncated } = bounded(recipes, RECIPE_RESULTS);
    return { recipes: items, truncated };
  },
});

const getRecipe = defineTool({
  name: 'get_recipe',
  description: 'One recipe with its ingredients (with their indexes, for changing them) and totals.',
  consent: 'ai_nutrition',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const { rows } = await ctx.tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.recipes t where t.id = ${input.id} and t.deleted_at is null`,
    );
    if (rows[0] === undefined) throw new ToolInputError('No such recipe');
    return recipeView(await presentRecipe(ctx.tx, rows[0].row));
  },
});

const listDishesTool = defineTool({
  name: 'list_dishes',
  description: 'The user’s cooked dishes (batches), most recently cooked first, with the share left of each.',
  consent: 'ai_nutrition',
  input: z.object({ leftoversOnly: z.boolean().optional().describe('Only dishes with something left') }),
  run: async (ctx, input) => {
    const dishes = await listDishes(ctx.tx, input.leftoversOnly === true ? sql`not t.finished` : sql`true`);
    const { items, truncated } = bounded(
      dishes
        .filter((d) => input.leftoversOnly !== true || d.remainingFraction > 0)
        .map((d) => ({
          id: d.id,
          name: d.name,
          recipeId: d.recipeId,
          cookedOn: d.cookedOn,
          servings: d.servings,
          totalGrams: d.totalGrams,
          finished: d.finished,
          remainingFraction: d.remainingFraction,
        })),
      DISH_RESULTS,
    );
    return { dishes: items, truncated };
  },
});

const getDish = defineTool({
  name: 'get_dish',
  description:
    'One dish with its ingredients (with their indexes), totals, share left and the latest diary entries that ate from it.',
  consent: 'ai_nutrition',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const { rows } = await ctx.tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.dishes t where t.id = ${input.id} and t.deleted_at is null`,
    );
    if (rows[0] === undefined) throw new ToolInputError('No such dish');
    const dish = await presentDish(ctx.tx, rows[0].row);
    const portions = bounded((await dishPortions(ctx.tx, dish.id)).toReversed(), ENTRY_RESULTS);
    return {
      ...recipeView(dish),
      recipeId: dish.recipeId,
      cookedOn: dish.cookedOn,
      finished: dish.finished,
      remainingFraction: dish.remainingFraction,
      portions: portions.items,
      truncated: portions.truncated,
    };
  },
});

// Diary writes ---------------------------------------------------------------------------------------------------------

async function logEntry(ctx: ToolContext, entry: DiaryEntryData) {
  const row = await createRow(ctx, diaryEntryEntity, entry);
  const card = await mealCard(ctx.tx, 'created', entry, [row.id]);
  ctx.change({ card, rows: [changedRow('diary_entry', row)] });
  return changeSummary(card);
}

const logFood = defineTool({
  name: 'log_food',
  description: 'Adds a food from search_foods to the diary, with an amount in g (or ml).',
  consent: 'ai_nutrition',
  input: z.object({ date, meal, food: FoodRef, amount }),
  run: async (ctx, input) => {
    const food = await findFood(ctx, input.food);
    return logEntry(ctx, {
      date: input.date,
      meal: input.meal,
      foodSource: input.food.source,
      foodRef: input.food.ref,
      name: food.name.slice(0, 200),
      amount: input.amount,
      amountUnit: food.basis,
      servingUnit: null,
      servingCount: null,
      nutrients: scaleDishNutrients(food.nutrients, input.amount / 100),
      source: 'ai_text',
      dishId: null,
      dishFraction: null,
    });
  },
});

const logEstimate = defineTool({
  name: 'log_estimate',
  description: 'Adds an entry with your own estimate of its nutrients, when no food from search_foods fits.',
  consent: 'ai_nutrition',
  input: z.object({
    date,
    meal,
    name: z.string().trim().min(1).max(200),
    amount: amount.optional(),
    estimate: Estimate,
  }),
  run: (ctx, input) =>
    logEntry(ctx, {
      date: input.date,
      meal: input.meal,
      foodSource: null,
      foodRef: null,
      name: input.name,
      amount: input.amount ?? null,
      amountUnit: input.amount === undefined ? null : 'g',
      servingUnit: null,
      servingCount: null,
      nutrients: estimated(input.estimate),
      source: 'ai_text',
      dishId: null,
      dishFraction: null,
    }),
});

const updateDiaryEntry = defineTool({
  name: 'update_diary_entry',
  description:
    'Changes a diary entry: move it to another day or meal, change its amount (nutrients scale with it), or for a dish portion the share of the dish it ate.',
  consent: 'ai_nutrition',
  input: z.object({
    id,
    date: date.optional(),
    meal: meal.optional(),
    amount: amount.optional().describe('New amount in its unit; not for dish portions'),
    fraction: z.number().gt(0).max(1).optional().describe('New share of the dish, for a dish portion'),
  }),
  run: async (ctx, input) => {
    const before = await lockRow(ctx, diaryEntryEntity, input.id);
    const entry = resource<DiaryEntry>(diaryEntryEntity, before);
    const { id: _id, version: _version, ...data } = entry;
    const next: DiaryEntryData = { ...data, date: input.date ?? entry.date, meal: input.meal ?? entry.meal };
    if (input.amount !== undefined) {
      if (entry.dishId !== null) throw new ToolInputError('For a dish portion, change `fraction`');
      if (entry.amount === null) throw new ToolInputError('This entry has no amount to change');
      const factor = input.amount / entry.amount;
      Object.assign(next, {
        amount: input.amount,
        servingCount: null,
        servingUnit: null,
        nutrients: scaleDishNutrients(entry.nutrients, factor),
      });
    }
    if (input.fraction !== undefined) {
      if (entry.dishId === null) throw new ToolInputError('Only a dish portion has a fraction');
      const dishRow = await lockLive(ctx.tx, 'dishes', entry.dishId);
      const dish = resource<DishData>(dishEntity, dishRow);
      const others = (await eatenShares(ctx.tx, entry.dishId)) - (entry.dishFraction ?? 0);
      const fraction = shareToLog(input.fraction, remainingFraction([others]));
      if (fraction === undefined) throw new ProblemException('dish_portion_exceeds_remainder');
      const portion = portionAmount(dish, fraction);
      const grams = portion.grams !== null && portion.grams > 0 && portion.grams <= 10_000 ? portion.grams : null;
      const servings =
        portion.servings !== null && portion.servings > 0 && portion.servings <= 100 ? portion.servings : null;
      Object.assign(next, {
        dishFraction: fraction,
        nutrients: portion.nutrients,
        amount: grams,
        amountUnit: grams === null ? null : 'g',
        servingCount: servings,
        servingUnit: servings === null ? null : 'portion',
      });
    }
    const row = await replaceRow(ctx, diaryEntryEntity, input.id, next);
    const card = await mealCard(ctx.tx, 'updated', next, [row.id]);
    ctx.change({ card, rows: [changedRow('diary_entry', row, before)] });
    return changeSummary(card);
  },
});

const deleteDiaryEntry = defineTool({
  name: 'delete_diary_entry',
  description: 'Removes an entry from the diary (a dish portion goes back to the dish’s leftovers).',
  consent: 'ai_nutrition',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const before = await lockRow(ctx, diaryEntryEntity, input.id);
    const entry = resource<DiaryEntry>(diaryEntryEntity, before);
    const row = (await write(
      ctx.tx,
      sql`update app.diary_entries t set deleted_at = now() where t.id = ${input.id} returning to_jsonb(t) as row`,
    ))!;
    const card = await mealCard(ctx.tx, 'deleted', entry, [], [entry]);
    ctx.change({ card, rows: [changedRow('diary_entry', row, before)] });
    return changeSummary(card);
  },
});

const logDishPortion = defineTool({
  name: 'log_dish_portion',
  description:
    'Logs a portion of a cooked dish to the diary: a share of the batch, a number of servings, grams, or the rest of it.',
  consent: 'ai_nutrition',
  input: z.object({
    dishId: id,
    date,
    meal,
    fraction: z.number().gt(0).max(1).optional().describe('Share of the whole batch, e.g. 0.75'),
    servings: z.number().gt(0).max(100).optional(),
    grams: z.number().gt(0).max(50_000).optional(),
    rest: z.boolean().optional().describe('Everything that is left'),
  }),
  run: async (ctx, input) => {
    const given = [input.fraction, input.servings, input.grams, input.rest === true ? true : undefined];
    if (given.filter((v) => v !== undefined).length !== 1)
      throw new ToolInputError('Give exactly one of fraction, servings, grams or rest');
    const portion: DishPortion | undefined =
      input.fraction !== undefined
        ? { kind: 'fraction', value: input.fraction }
        : input.servings !== undefined
          ? { kind: 'servings', value: input.servings }
          : input.grams !== undefined
            ? { kind: 'grams', value: input.grams }
            : undefined;
    const { entry } = await eatFromDish(
      ctx.tx,
      input.dishId,
      input,
      (dish, remaining) => (portion === undefined ? remaining : portionFraction(dish, portion)),
      'ai_text',
    ).catch((error: unknown) => {
      if (error instanceof ProblemException && error.code === 'not_found') throw new ToolInputError('No such dish');
      if (error instanceof ProblemException && error.code === 'bad_request')
        throw new ToolInputError('That portion can’t be computed for this dish (servings need a serving count)');
      throw error;
    });
    const card = await mealCard(ctx.tx, 'created', input, [entry.id]);
    ctx.change({
      card,
      rows: [{ entity: 'diary_entry', id: entry.id, before: null, from: null, version: entry.version }],
    });
    return changeSummary(card);
  },
});

// Recipe and dish writes -----------------------------------------------------------------------------------------------

const createRecipe = defineTool({
  name: 'create_recipe',
  description: 'Saves a new recipe from ingredients (foods from search_foods, or estimates).',
  consent: 'ai_nutrition',
  input: z.object({
    name: z.string().trim().min(1).max(200),
    ingredients: Ingredients,
    servings: yieldServings,
    totalGrams: yieldGrams,
  }),
  run: async (ctx, input) => {
    const data: RecipeData = {
      name: input.name,
      ingredients: await ingredientsOf(ctx, input.ingredients),
      servings: input.servings ?? null,
      totalGrams: input.totalGrams ?? null,
    };
    const row = await createRow(ctx, recipeEntity, data);
    const card = recipeCard('created', await presentRecipe(ctx.tx, row));
    ctx.change({ card, rows: [changedRow('recipe', row)] });
    return changeSummary(card);
  },
});

const updateRecipe = defineTool({
  name: 'update_recipe',
  description: 'Changes a recipe: its name, yield, or ingredients (give the complete new list; keep ones by index).',
  consent: 'ai_nutrition',
  input: z.object({
    id,
    name: z.string().trim().min(1).max(200).optional(),
    ingredients: Ingredients.optional(),
    servings: yieldServings,
    totalGrams: yieldGrams,
  }),
  run: async (ctx, input) => {
    const before = await lockLive(ctx.tx, 'recipes', input.id).catch(notFound('recipe'));
    const recipe = resource<RecipeData>(recipeEntity, before);
    const data: RecipeData = {
      name: input.name ?? recipe.name,
      ingredients:
        input.ingredients === undefined
          ? recipe.ingredients
          : await ingredientsOf(ctx, input.ingredients, recipe.ingredients),
      servings: input.servings === undefined ? recipe.servings : input.servings,
      totalGrams: input.totalGrams === undefined ? recipe.totalGrams : input.totalGrams,
    };
    const row = await replaceRow(ctx, recipeEntity, input.id, data);
    const card = recipeCard('updated', await presentRecipe(ctx.tx, row));
    ctx.change({ card, rows: [changedRow('recipe', row, before)] });
    return changeSummary(card);
  },
});

async function createDish(ctx: ToolContext, data: DishData) {
  const row = await createRow(ctx, dishEntity, data);
  const card = await dishCard(ctx.tx, 'created', dishView(row, 0));
  ctx.change({ card, rows: [changedRow('dish', row)] });
  return changeSummary(card);
}

const cookRecipe = defineTool({
  name: 'cook_recipe',
  description:
    'Records that the user cooked a recipe: a new dish (batch) with a copy of its ingredients, which may differ from the recipe this time. Log portions of it with log_dish_portion.',
  consent: 'ai_nutrition',
  input: z.object({
    recipeId: id,
    cookedOn: date.optional().describe('Default: today'),
    ingredients: Ingredients.optional().describe('This batch’s ingredients, if they differ; indexes are the recipe’s'),
    servings: yieldServings,
    totalGrams: yieldGrams,
  }),
  run: async (ctx, input) => {
    const recipeRow = await lockLive(ctx.tx, 'recipes', input.recipeId).catch(notFound('recipe'));
    const recipe = resource<RecipeData & { id: string }>(recipeEntity, recipeRow);
    return createDish(ctx, {
      recipeId: recipe.id,
      name: recipe.name,
      ingredients:
        input.ingredients === undefined
          ? recipe.ingredients
          : await ingredientsOf(ctx, input.ingredients, recipe.ingredients),
      servings: input.servings === undefined ? recipe.servings : input.servings,
      totalGrams: input.totalGrams === undefined ? recipe.totalGrams : input.totalGrams,
      cookedOn: input.cookedOn ?? ctx.today,
      finished: false,
    });
  },
});

const createDishTool = defineTool({
  name: 'create_dish',
  description: 'Records a cooked batch without a recipe. Log portions of it with log_dish_portion.',
  consent: 'ai_nutrition',
  input: z.object({
    name: z.string().trim().min(1).max(200),
    ingredients: Ingredients,
    cookedOn: date.optional().describe('Default: today'),
    servings: yieldServings,
    totalGrams: yieldGrams,
  }),
  run: async (ctx, input) =>
    createDish(ctx, {
      recipeId: null,
      name: input.name,
      ingredients: await ingredientsOf(ctx, input.ingredients),
      servings: input.servings ?? null,
      totalGrams: input.totalGrams ?? null,
      cookedOn: input.cookedOn ?? ctx.today,
      finished: false,
    }),
});

const updateDish = defineTool({
  name: 'update_dish',
  description:
    'Changes a dish: its name, yield, ingredients (complete new list; keep ones by index) or whether it is finished (off the leftovers). Logged portions keep their values.',
  consent: 'ai_nutrition',
  input: z.object({
    id,
    name: z.string().trim().min(1).max(200).optional(),
    ingredients: Ingredients.optional(),
    servings: yieldServings,
    totalGrams: yieldGrams,
    finished: z.boolean().optional(),
  }),
  run: async (ctx, input) => {
    const before = await lockLive(ctx.tx, 'dishes', input.id).catch(notFound('dish'));
    const dish = resource<DishData>(dishEntity, before);
    const data: DishData = {
      ...dish,
      name: input.name ?? dish.name,
      ingredients:
        input.ingredients === undefined
          ? dish.ingredients
          : await ingredientsOf(ctx, input.ingredients, dish.ingredients),
      servings: input.servings === undefined ? dish.servings : input.servings,
      totalGrams: input.totalGrams === undefined ? dish.totalGrams : input.totalGrams,
      finished: input.finished ?? dish.finished,
    };
    const row = await replaceRow(ctx, dishEntity, input.id, data);
    const card = await dishCard(ctx.tx, 'updated', await presentDish(ctx.tx, row));
    ctx.change({ card, rows: [changedRow('dish', row, before)] });
    return changeSummary(card);
  },
});

const notFound = (what: string) => (error: unknown) => {
  if (error instanceof ProblemException && error.code === 'not_found') throw new ToolInputError(`No such ${what}`);
  throw error;
};

export const NUTRITION_TOOLS: readonly CoachTool[] = [
  getDiaryDay,
  getNutritionDays,
  searchFoods,
  listRecipes,
  getRecipe,
  listDishesTool,
  getDish,
  logFood,
  logEstimate,
  updateDiaryEntry,
  deleteDiaryEntry,
  logDishPortion,
  createRecipe,
  updateRecipe,
  cookRecipe,
  createDishTool,
  updateDish,
];
