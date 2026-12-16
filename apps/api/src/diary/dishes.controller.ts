import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  CombineEntriesRequest,
  type CombineEntriesResult,
  CookRecipe,
  type DiaryEntry,
  type DiaryEntryData,
  type Dish,
  DishData,
  type DishList,
  DishPortionRequest,
  type DishPortionResult,
  DishRestRequest,
  DishToRecipeRequest,
  type DishToRecipeResult,
  type Recipe,
  type RecipeData,
  type RecipeList,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import {
  combineEntries,
  dishNutrients,
  type DishPortion,
  hasLeftover,
  portionAmount,
  portionFraction,
  remainingFraction,
  shareToLog,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';
import type * as z from 'zod';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { crudController, itemController } from '../strength/routines.controller.js';
import { create, resource, write } from '../strength/synced-resource.js';
import { healthDataVisible, type SyncRow } from '../sync/entity.js';
import { diaryEntryEntity, dishEntity, recipeEntity } from './entities.js';

// Recipes and dishes (task 3.9) over REST: the CRUD of both synced entities plus the operations a client calls while
// cooking and eating, kept small so the AI chat's tools (#86) can call them too: cook a recipe, log a portion of a
// dish, add its rest, and save a dish's adjusted ingredients as a recipe. Devices do the same offline through the sync
// push with the arithmetic of packages/domain → dish.ts; these endpoints compute it on the server.

/** For reads: `403 consent_required` without an active health-data consent. */
async function requireHealthData(tx: Transaction): Promise<void> {
  if (!(await healthDataVisible(tx))) throw new ProblemException('consent_required');
}

/**
 * For writes that read or write a dish: the user's sync lock, then the health-data consent held (`for share`) until
 * the transaction ends, the order every synced writer takes (ADR-0006). A withdrawal waits for the write.
 */
export async function beginHealthWrite(tx: Transaction): Promise<void> {
  await tx.execute(sql`select app.sync_begin()`);
  await assertHealthDataConsent(tx);
}

export const presentRecipe = (_tx: Transaction, row: SyncRow): Promise<Recipe> => {
  const recipe = resource<Omit<Recipe, 'nutrients'>>(recipeEntity, row);
  return Promise.resolve({ ...recipe, nutrients: dishNutrients(recipe) });
};

/** The shares of the dish its live diary entries ate. */
export async function eatenShares(tx: Transaction, dishId: string): Promise<number> {
  const { rows } = await tx.execute<{ eaten: number | null }>(
    sql`select sum(e.dish_fraction)::float8 as eaten from app.diary_entries e
        where e.dish_id = ${dishId} and e.deleted_at is null`,
  );
  return rows[0]?.eaten ?? 0;
}

export function dishView(row: SyncRow, eaten: number): Dish {
  const dish = resource<Omit<Dish, 'nutrients' | 'remainingFraction'>>(dishEntity, row);
  return { ...dish, nutrients: dishNutrients(dish), remainingFraction: remainingFraction([eaten]) };
}

export const presentDish = async (tx: Transaction, row: SyncRow): Promise<Dish> =>
  dishView(row, await eatenShares(tx, row.id));

/** Live dishes with what they have left, in one query; `where` is over the alias `t`. */
export async function listDishes(tx: Transaction, where: ReturnType<typeof sql>): Promise<Dish[]> {
  await requireHealthData(tx);
  const { rows } = await tx.execute<{ row: SyncRow; eaten: number | null }>(
    sql`select to_jsonb(t) as row,
          (select sum(e.dish_fraction)::float8 from app.diary_entries e
            where e.dish_id = t.id and e.deleted_at is null) as eaten
        from app.dishes t where t.deleted_at is null and ${where}
        order by t.cooked_on desc, t.created_at desc, t.id`,
  );
  return rows.map(({ row, eaten }) => dishView(row, eaten ?? 0));
}

/** A live row locked for the operation, after the user's sync lock (the order every synced writer takes). */
export async function lockLive(tx: Transaction, table: 'recipes' | 'dishes', id: string): Promise<SyncRow> {
  await tx.execute(sql`select app.sync_begin()`);
  const { rows } = await tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${sql.identifier('app')}.${sql.identifier(table)} t
        where t.id = ${id} and t.deleted_at is null for update`,
  );
  const row = rows[0]?.row;
  if (row === undefined) throw new ProblemException('not_found');
  return row;
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ProblemException('bad_request');
  return parsed.data;
}

@Controller('recipes')
export class RecipesController extends crudController<Recipe, RecipeList>(
  recipeEntity,
  sql`lower(t.name)`,
  presentRecipe,
) {
  /** Cook the recipe: a new dish with a snapshot of its ingredients, which later recipe edits don't change. */
  @Post(':id/dishes')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async cook(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<Dish> {
    const input = parse(CookRecipe, body);
    const recipe = resource<RecipeData & { id: string }>(recipeEntity, await lockLive(tx, 'recipes', id));
    const dish: DishData = {
      recipeId: recipe.id,
      name: recipe.name,
      ingredients: recipe.ingredients,
      servings: input.servings ?? recipe.servings,
      totalGrams: input.totalGrams ?? recipe.totalGrams,
      cookedOn: input.cookedOn,
      finished: false,
    };
    return dishView(await create(tx, dishEntity, dish), 0);
  }
}

@Controller('diary/leftovers')
export class LeftoversController {
  /** Dishes with something left that aren't finished, most recently cooked first: "Chili, ¼ left". */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<DishList> {
    const dishes = await listDishes(tx, sql`not t.finished`);
    return { items: dishes.filter((d) => hasLeftover(d.remainingFraction)) };
  }
}

@Controller('dishes')
export class DishesController extends itemController<Dish>(dishEntity, presentDish) {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<DishList> {
    return { items: await listDishes(tx, sql`true`) };
  }

  /**
   * Combine logged foods into a dish afterwards (#675), in this transaction: a new dish of the entries' foods, amounts
   * and snapshots, cooked on their day; the entries tombstoned; and one entry in `meal` eating the whole dish, so the
   * day's totals stay the same. `404` for an entry that isn't live, `412` for one changed since its given version,
   * `400` for entries of different days or one that can't be an ingredient (a dish portion, no amount).
   */
  @Post('from-entries')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async combine(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<CombineEntriesResult> {
    const input = parse(CombineEntriesRequest, body);
    await beginHealthWrite(tx);
    // Ids are validated UUIDs. Locked in id order, so two combines of overlapping entries can't deadlock.
    const { rows } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.diary_entries t
          where t.id = any(${`{${input.entries.map((e) => e.id).join(',')}}`}::uuid[]) and t.deleted_at is null
          order by t.id for update`,
    );
    const byId = new Map(rows.map(({ row }) => [row.id, row]));
    const entries = input.entries.map(({ id, version }) => {
      const row = byId.get(id);
      if (row === undefined) throw new ProblemException('not_found');
      if (row.version !== version) throw new ProblemException('precondition_failed');
      return resource<DiaryEntryData>(diaryEntryEntity, row);
    });
    const date = entries[0]!.date;
    if (entries.some((e) => e.date !== date)) throw new ProblemException('bad_request');
    const ingredients = combineEntries(entries);
    if (ingredients === undefined) throw new ProblemException('bad_request');
    const dish = DishData.safeParse({
      recipeId: null,
      name: input.name,
      ingredients,
      servings: null,
      totalGrams: null,
      cookedOn: date,
      finished: false,
    });
    // Within each entry's caps, but the sum may exceed what one entry can hold.
    if (!dish.success) throw new ProblemException('bad_request');
    const dishRow = await create(tx, dishEntity, dish.data);
    await write(
      tx,
      sql`update app.diary_entries t set deleted_at = now()
          where t.id = any(${`{${input.entries.map((e) => e.id).join(',')}}`}::uuid[]) and t.deleted_at is null`,
    );
    const entryRow = await create(
      tx,
      diaryEntryEntity,
      portionEntry(dish.data, dishRow.id, 1, { date, meal: input.meal }, 'manual'),
    );
    return {
      dish: dishView(dishRow, await eatenShares(tx, dishRow.id)),
      entry: resource<DiaryEntry>(diaryEntryEntity, entryRow),
    };
  }

  /**
   * Eat a portion: a diary entry with the portion's nutrient snapshot in the given meal. `409
   * dish_portion_exceeds_remainder` when the dish is finished or has less left than the portion.
   */
  @Post(':id/portions')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async portion(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<DishPortionResult> {
    const input = parse(DishPortionRequest, body);
    const portion: DishPortion =
      input.fraction !== undefined
        ? { kind: 'fraction', value: input.fraction }
        : input.servings !== undefined
          ? { kind: 'servings', value: input.servings }
          : { kind: 'grams', value: input.grams! };
    return eatFromDish(tx, id, input, (dish) => portionFraction(dish, portion));
  }

  /** Eat what is left of the dish, e.g. leftovers on another day. */
  @Post(':id/rest')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async rest(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<DishPortionResult> {
    const input = parse(DishRestRequest, body);
    return eatFromDish(tx, id, input, (_dish, remaining) => remaining);
  }

  /**
   * Save the dish's ingredients and yield as a recipe: a new one (which the dish then links to) or over the dish's
   * recipe, keeping its name. `404` for `linked` without a live recipe.
   */
  @Post(':id/recipe')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async toRecipe(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<DishToRecipeResult> {
    const input = parse(DishToRecipeRequest, body);
    await beginHealthWrite(tx);
    let dishRow = await lockLive(tx, 'dishes', id);
    const dish = resource<DishData>(dishEntity, dishRow);
    let recipeRow: SyncRow;
    if (input.target === 'new') {
      const recipe: RecipeData = {
        name: input.name ?? dish.name,
        ingredients: dish.ingredients,
        servings: dish.servings,
        totalGrams: dish.totalGrams,
      };
      recipeRow = await create(tx, recipeEntity, recipe);
      dishRow = (await write(
        tx,
        sql`update app.dishes t set recipe_id = ${recipeRow.id} where t.id = ${id} returning to_jsonb(t) as row`,
      ))!;
    } else {
      if (dish.recipeId === null) throw new ProblemException('not_found');
      await lockLive(tx, 'recipes', dish.recipeId);
      recipeRow = (await write(
        tx,
        sql`update app.recipes t
            set ingredients = ${JSON.stringify(dish.ingredients)}, servings = ${dish.servings},
                total_grams = ${dish.totalGrams}
            where t.id = ${dish.recipeId} returning to_jsonb(t) as row`,
      ))!;
    }
    return { recipe: await presentRecipe(tx, recipeRow), dish: await presentDish(tx, dishRow) };
  }
}

/**
 * Logs the share `choose` picks (undefined: an impossible portion, `400`) from the locked dish. `409
 * dish_portion_exceeds_remainder` when the dish is finished or has less left than the portion. The chat logs as `ai_text`.
 */
export async function eatFromDish(
  tx: Transaction,
  id: string,
  target: { date: string; meal: DiaryEntryData['meal'] },
  choose: (dish: DishData, remaining: number) => number | undefined,
  source: DiaryEntryData['source'] = 'manual',
): Promise<DishPortionResult> {
  await beginHealthWrite(tx);
  const row = await lockLive(tx, 'dishes', id);
  const dish = resource<DishData>(dishEntity, row);
  const remaining = remainingFraction([await eatenShares(tx, id)]);
  if (dish.finished || !hasLeftover(remaining)) throw new ProblemException('dish_portion_exceeds_remainder');
  const chosen = choose(dish, remaining);
  if (chosen === undefined) throw new ProblemException('bad_request');
  // More than is left is refused; within rounding of the remainder, exactly the remainder is logged.
  const fraction = shareToLog(chosen, remaining);
  if (fraction === undefined) throw new ProblemException('dish_portion_exceeds_remainder');
  const entryRow = await create(tx, diaryEntryEntity, portionEntry(dish, id, fraction, target, source));
  return {
    entry: resource<DiaryEntry>(diaryEntryEntity, entryRow),
    dish: dishView(row, await eatenShares(tx, id)),
  };
}

/**
 * The diary entry for a share of a dish: its name, the share's nutrient snapshot, and grams and servings where they
 * are within an entry's bounds. The same as the iPhone's (`Diary.dishEntry`).
 */
export function portionEntry(
  dish: DishData,
  id: string,
  fraction: number,
  target: { date: string; meal: DiaryEntryData['meal'] },
  source: DiaryEntryData['source'],
): DiaryEntryData {
  const amount = portionAmount(dish, fraction);
  const grams = amount.grams !== null && amount.grams > 0 && amount.grams <= 10_000 ? amount.grams : null;
  const servings = amount.servings !== null && amount.servings > 0 && amount.servings <= 100 ? amount.servings : null;
  return {
    date: target.date,
    meal: target.meal,
    foodSource: null,
    foodRef: null,
    name: dish.name,
    amount: grams,
    amountUnit: grams === null ? null : 'g',
    servingUnit: servings === null ? null : 'portion',
    servingCount: servings,
    nutrients: amount.nutrients,
    source,
    dishId: id,
    dishFraction: fraction,
  };
}
