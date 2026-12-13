import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  check,
  date,
  doublePrecision,
  boolean,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';
import { servingUnits } from './food.js';

// Nutrition diary (task 3.3): custom foods, diary entries, water and favourite foods, all synced entities (ADR-0004),
// so the iPhone logs offline. A diary entry references a catalog food as `(food_source, food_ref)` without a foreign
// key and keeps a **nutrient snapshot** of what was logged: a later catalog change, OFF re-import or deleted custom
// food never rewrites history. Quick-add entries have no food, only the snapshot. Recents are derived from the
// entries. Row-level security, grants and triggers are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

/** Where a logged food comes from: a catalog dataset (`bls`, `off`) or one of the user's custom foods. */
export const diaryFoodSources = ['bls', 'off', 'custom'] as const;
export const diaryMeals = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
/** How the entry was logged. */
export const diaryEntrySources = ['manual', 'barcode', 'ai_photo', 'ai_text'] as const;
/** What amounts and nutrients are per: grams, or millilitres for liquids. */
export const foodAmountUnits = ['g', 'ml'] as const;
export const customFoodOrigins = ['manual', 'ai_estimate'] as const;

/** The sync columns every synced table has (ADR-0004 → Synced tables). */
const synced = () => ({
  id: uuid('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  version: bigint('version', { mode: 'number' }).notNull().default(1),
  changeSeq: bigint('change_seq', { mode: 'number' }).notNull(),
  deletedAt: timestamptz('deleted_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
});

const feedIndexes = (name: string, t: Record<'userId' | 'changeSeq' | 'id' | 'deletedAt', AnyPgColumn>) => [
  index(`${name}_feed_idx`).on(t.userId, t.changeSeq, t.id),
  index(`${name}_purge_idx`)
    .on(t.deletedAt)
    .where(sql`${t.deletedAt} is not null`),
];

/** A food the user created: private (RLS), never part of the BLS or OFF datasets or the ODbL export. */
export const customFoods = app.table(
  'custom_foods',
  {
    ...synced(),
    name: text('name').notNull(),
    brand: text('brand'),
    basis: text('basis', { enum: foodAmountUnits }).notNull(),
    /** Nutrients per 100 g or ml (packages/contracts → DiaryNutrients), validated by the API. */
    nutrients: jsonb('nutrients').notNull(),
    /** Typical servings, `[{ unit, grams }]`, validated by the API. */
    servings: jsonb('servings')
      .notNull()
      .default(sql`'[]'::jsonb`),
    origin: text('origin', { enum: customFoodOrigins }).notNull(),
  },
  (t) => [
    ...feedIndexes('custom_foods', t),
    check('custom_foods_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
    check('custom_foods_brand_check', sql`length(${t.brand}) between 1 and 100`),
    check('custom_foods_basis_check', sql`${t.basis} in (${inList(foodAmountUnits)})`),
    check('custom_foods_nutrients_check', sql`jsonb_typeof(${t.nutrients}) = 'object'`),
    check(
      'custom_foods_servings_check',
      sql`jsonb_typeof(${t.servings}) = 'array' and jsonb_array_length(${t.servings}) <= 10`,
    ),
    check('custom_foods_origin_check', sql`${t.origin} in (${inList(customFoodOrigins)})`),
  ],
);

/**
 * One logged food or quick-add on a local day. `nutrients` is the snapshot of the logged amount (totals, not per
 * 100 g), so day totals are sums and history stays as logged.
 */
export const diaryEntries = app.table(
  'diary_entries',
  {
    ...synced(),
    /** The day in the user's time zone. */
    date: date('date', { mode: 'string' }).notNull(),
    meal: text('meal', { enum: diaryMeals }).notNull(),
    /** Both null for a quick-add. A custom food's ref is its id; no foreign key, the snapshot outlives it. */
    foodSource: text('food_source', { enum: diaryFoodSources }),
    foodRef: text('food_ref'),
    /** The food's name when logged, or an optional label of a quick-add. */
    name: text('name'),
    amount: doublePrecision('amount'),
    amountUnit: text('amount_unit', { enum: foodAmountUnits }),
    /** The serving the amount was chosen as (informational): `serving_count` × one `serving_unit`. */
    servingUnit: text('serving_unit', { enum: servingUnits }),
    servingCount: doublePrecision('serving_count'),
    /** Nutrient snapshot of the logged amount (packages/contracts → DiaryNutrients), validated by the API. */
    nutrients: jsonb('nutrients').notNull(),
    source: text('source', { enum: diaryEntrySources }).notNull(),
    /**
     * A portion of a dish (task 3.9): the dish and the share of it eaten. No foreign key: the snapshot outlives the
     * dish. A dish's remainder is 1 minus the shares of its live entries.
     */
    dishId: uuid('dish_id'),
    dishFraction: doublePrecision('dish_fraction'),
  },
  (t) => [
    ...feedIndexes('diary_entries', t),
    index('diary_entries_date_idx').on(t.userId, t.date),
    index('diary_entries_dish_idx')
      .on(t.userId, t.dishId)
      .where(sql`${t.dishId} is not null`),
    check('diary_entries_meal_check', sql`${t.meal} in (${inList(diaryMeals)})`),
    check(
      'diary_entries_food_check',
      sql`(${t.foodSource} is null) = (${t.foodRef} is null)
        and (${t.foodSource} is null or (${t.foodSource} in (${inList(diaryFoodSources)})
          and length(${t.foodRef}) between 1 and 64 and ${t.name} is not null and ${t.amount} is not null))`,
    ),
    check('diary_entries_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
    check(
      'diary_entries_amount_check',
      sql`(${t.amount} is null) = (${t.amountUnit} is null) and ${t.amount} > 0 and ${t.amount} <= 10000
        and ${t.amountUnit} in (${inList(foodAmountUnits)})`,
    ),
    check(
      'diary_entries_serving_check',
      sql`(${t.servingUnit} is null) = (${t.servingCount} is null) and ${t.servingCount} > 0 and ${t.servingCount} <= 100
        and ${t.servingUnit} in (${inList(servingUnits)})`,
    ),
    check('diary_entries_nutrients_check', sql`jsonb_typeof(${t.nutrients}) = 'object'`),
    check('diary_entries_source_check', sql`${t.source} in (${inList(diaryEntrySources)})`),
    check(
      'diary_entries_dish_check',
      sql`(${t.dishId} is null) = (${t.dishFraction} is null) and ${t.dishFraction} > 0 and ${t.dishFraction} <= 1
        and (${t.dishId} is null or ${t.foodSource} is null)`,
    ),
  ],
);

/** Water drunk on a local day. */
export const waterEntries = app.table(
  'water_entries',
  {
    ...synced(),
    date: date('date', { mode: 'string' }).notNull(),
    amountMl: doublePrecision('amount_ml').notNull(),
  },
  (t) => [
    ...feedIndexes('water_entries', t),
    index('water_entries_date_idx').on(t.userId, t.date),
    check('water_entries_amount_ml_check', sql`${t.amountMl} > 0 and ${t.amountMl} <= 5000`),
  ],
);

/** A food the user marked as favourite. `name` is the food's name when marked, to list favourites offline. */
export const favouriteFoods = app.table(
  'favourite_foods',
  {
    ...synced(),
    foodSource: text('food_source', { enum: diaryFoodSources }).notNull(),
    foodRef: text('food_ref').notNull(),
    name: text('name').notNull(),
  },
  (t) => [
    ...feedIndexes('favourite_foods', t),
    // One live favourite per food; a second device's offline create of the same food is rejected and dropped.
    uniqueIndex('favourite_foods_food_key')
      .on(t.userId, t.foodSource, t.foodRef)
      .where(sql`${t.deletedAt} is null`),
    check('favourite_foods_food_source_check', sql`${t.foodSource} in (${inList(diaryFoodSources)})`),
    check('favourite_foods_food_ref_check', sql`length(${t.foodRef}) between 1 and 64`),
    check('favourite_foods_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
  ],
);

// Recipes and dishes (task 3.9): a dish layer between the diary's meals and its foods. A recipe is reusable; a dish is
// one cooked batch with its own snapshot of the ingredients, so a later recipe edit never changes a logged dish.
// Ingredients are a jsonb array (packages/contracts → DishIngredient), each with the nutrient snapshot of its amount,
// so the totals are sums and a device computes them offline. Yield: servings and/or the total (cooked) weight.

const recipeChecks = (
  name: string,
  t: { name: AnyPgColumn; ingredients: AnyPgColumn; servings: AnyPgColumn; totalGrams: AnyPgColumn },
) => [
  check(`${name}_name_check`, sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
  check(
    `${name}_ingredients_check`,
    sql`jsonb_typeof(${t.ingredients}) = 'array' and jsonb_array_length(${t.ingredients}) <= 50`,
  ),
  check(`${name}_servings_check`, sql`${t.servings} > 0 and ${t.servings} <= 100`),
  check(`${name}_total_grams_check`, sql`${t.totalGrams} > 0 and ${t.totalGrams} <= 50000`),
];

/** A reusable, private recipe. Describes food, not the user, like a custom food. */
export const recipes = app.table(
  'recipes',
  {
    ...synced(),
    name: text('name').notNull(),
    ingredients: jsonb('ingredients').notNull(),
    /** How many servings the recipe makes. */
    servings: doublePrecision('servings'),
    /** The total weight it makes, cooked, in grams. */
    totalGrams: doublePrecision('total_grams'),
  },
  (t) => [...feedIndexes('recipes', t), ...recipeChecks('recipes', t)],
);

/**
 * A cooked batch, from a recipe or ad hoc: health data, like the diary entries that eat it. `recipe_id` has no foreign
 * key: the dish keeps its snapshot when the recipe is gone. `finished` takes a dish off the leftovers without logging
 * the rest (thrown away, given away).
 */
export const dishes = app.table(
  'dishes',
  {
    ...synced(),
    recipeId: uuid('recipe_id'),
    name: text('name').notNull(),
    ingredients: jsonb('ingredients').notNull(),
    servings: doublePrecision('servings'),
    totalGrams: doublePrecision('total_grams'),
    /** The day it was cooked, in the user's time zone. */
    cookedOn: date('cooked_on', { mode: 'string' }).notNull(),
    finished: boolean('finished').notNull().default(false),
  },
  (t) => [
    ...feedIndexes('dishes', t),
    index('dishes_cooked_on_idx').on(t.userId, t.cookedOn),
    ...recipeChecks('dishes', t),
  ],
);
