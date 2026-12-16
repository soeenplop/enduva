import * as z from 'zod';

import { ServingUnit } from './food.js';

// Nutrition diary (task 3.3, 03-domain-model → Nutrition). Each `…Data` schema is the payload of a synced entity
// (ADR-0004): the whole state a sync upsert sends and a pull returns. The value lists match the database checks
// (packages/db/src/schema/diary.ts).
//
// A diary entry references a food as `(foodSource, foodRef)`: a catalog dataset and its key (the BLS code, the OFF
// barcode) or `custom` and the custom food's id. It carries a **nutrient snapshot** of the logged amount, computed by
// the client from the food's values when it is logged; later catalog changes never touch it.

const text = (max: number) => z.string().trim().min(1).max(max);
/** A nullable field that may also be left out: absent means `null`, so an upsert stays the whole state. */
const orNull = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);
const grams = z.number().min(0).max(100_000);

// Nullable enum fields use the value lists inline: a nullable `$ref` becomes `anyOf`, which the Swift generator drops.
const diaryFoodSources = ['bls', 'off', 'custom'] as const;
const amountUnits = ['g', 'ml'] as const;
const servingUnits = [
  'piece',
  'slice',
  'portion',
  'cup',
  'glass',
  'tablespoon',
  'teaspoon',
  'handful',
  'package',
] as const;

export const DiaryFoodSource = z
  .enum(diaryFoodSources)
  .meta({ id: 'DiaryFoodSource', description: 'A catalog dataset, or one of the user’s custom foods' });
export type DiaryFoodSource = z.output<typeof DiaryFoodSource>;
export const DiaryMeal = z.enum(['breakfast', 'lunch', 'dinner', 'snack']).meta({ id: 'DiaryMeal' });
export type DiaryMeal = z.output<typeof DiaryMeal>;
export const AmountUnit = z
  .enum(amountUnits)
  .meta({ id: 'AmountUnit', description: 'Grams, or millilitres for liquids' });

/**
 * Nutrients, the same fields as a catalog food's. Per 100 g/ml for a custom food, the logged amount's totals for a
 * diary entry. `null`: unknown (not the same as 0); a left-out field is `null`.
 */
export const DiaryNutrients = z
  .strictObject({
    energyKcal: orNull(z.number().min(0).max(100_000)),
    energyKj: orNull(z.number().min(0).max(500_000)),
    protein: orNull(grams),
    fat: orNull(grams),
    saturatedFat: orNull(grams),
    carbohydrate: orNull(grams),
    sugar: orNull(grams),
    fibre: orNull(grams),
    salt: orNull(grams),
    water: orNull(grams),
    alcohol: orNull(grams),
  })
  .meta({ id: 'DiaryNutrients' });
export type DiaryNutrients = z.output<typeof DiaryNutrients>;

const foodRef = z.string().min(1).max(64).meta({ description: 'BLS code, OFF barcode or custom food id' });
const localDate = z.iso.date().meta({ description: 'The day in the user’s time zone', example: '2026-12-07' });

export const CustomFoodData = z
  .strictObject({
    name: text(200),
    brand: orNull(text(100)),
    basis: AmountUnit,
    nutrients: DiaryNutrients.meta({ description: 'Per 100 g, or per 100 ml (`basis`)' }),
    servings: z
      .array(z.strictObject({ unit: ServingUnit, grams: z.number().gt(0).max(5000) }))
      .max(10)
      .default([]),
    origin: z.enum(['manual', 'ai_estimate']),
  })
  .meta({ id: 'CustomFoodData' });
export type CustomFoodData = z.output<typeof CustomFoodData>;

export const DiaryEntryData = z
  .strictObject({
    date: localDate,
    meal: DiaryMeal,
    foodSource: orNull(z.enum(diaryFoodSources)).meta({ description: 'Null with `foodRef` for a quick-add' }),
    foodRef: orNull(foodRef),
    name: orNull(text(200)).meta({ description: 'The food’s name when logged (required with a food), or a label' }),
    amount: orNull(z.number().gt(0).max(10_000)).meta({ description: 'Required with a food' }),
    amountUnit: orNull(z.enum(amountUnits)),
    servingUnit: orNull(z.enum(servingUnits)).meta({ description: 'The serving the amount was chosen as' }),
    servingCount: orNull(z.number().gt(0).max(100)),
    nutrients: DiaryNutrients.meta({ description: 'Snapshot of the logged amount’s totals' }),
    source: z.enum(['manual', 'barcode', 'ai_photo', 'ai_text']),
    dishId: orNull(z.uuid()).meta({ description: 'The dish this entry is a portion of (task 3.9); no food then' }),
    dishFraction: orNull(z.number().gt(0).max(1)).meta({
      description: 'The share of the dish eaten, with `dishId`. The dish’s remainder is 1 minus its entries’ shares',
    }),
  })
  .refine((e) => (e.foodSource === null) === (e.foodRef === null), { message: 'foodSource needs foodRef' })
  .refine((e) => e.foodSource === null || (e.name !== null && e.amount !== null), {
    message: 'A food needs name and amount',
  })
  .refine((e) => (e.amount === null) === (e.amountUnit === null), { message: 'amount needs amountUnit' })
  .refine((e) => (e.servingUnit === null) === (e.servingCount === null), { message: 'servingUnit needs servingCount' })
  .refine((e) => (e.dishId === null) === (e.dishFraction === null), { message: 'dishId needs dishFraction' })
  .refine((e) => e.dishId === null || e.foodSource === null, { message: 'A dish portion has no food' })
  .meta({ id: 'DiaryEntryData' });
export type DiaryEntryData = z.output<typeof DiaryEntryData>;

export const WaterEntryData = z
  .strictObject({ date: localDate, amountMl: z.number().gt(0).max(5000) })
  .meta({ id: 'WaterEntryData' });
export type WaterEntryData = z.output<typeof WaterEntryData>;

// Recipes and dishes (task 3.9): a dish layer between the meals and the foods. A recipe is reusable and private; a
// dish is one cooked batch with its own snapshot of the ingredients, from a recipe or ad hoc. A diary entry eats a
// share of a dish (`dishId`, `dishFraction`), and the dish's remainder is 1 minus its live entries' shares. Totals
// are the sums of the ingredients' snapshots (packages/domain → dish.ts), computed by the client like an entry's.

export const RECIPE_MAX_INGREDIENTS = 50;

export const DishIngredient = z
  .strictObject({
    foodSource: orNull(z.enum(diaryFoodSources)).meta({ description: 'Null with `foodRef` for a free ingredient' }),
    foodRef: orNull(foodRef),
    name: text(200).meta({ description: 'The food’s name when added' }),
    amount: z.number().gt(0).max(10_000),
    amountUnit: AmountUnit,
    nutrients: DiaryNutrients.meta({ description: 'Snapshot of this amount’s totals' }),
  })
  .refine((i) => (i.foodSource === null) === (i.foodRef === null), { message: 'foodSource needs foodRef' })
  .meta({ id: 'DishIngredient', description: 'An ingredient of a recipe or dish, with its nutrient snapshot' });
export type DishIngredient = z.output<typeof DishIngredient>;

/** The caps of a diary snapshot (`DiaryNutrients`): a batch stays within them, so any share of it can be logged. */
export const DIARY_NUTRIENT_CAPS = {
  energyKcal: 100_000,
  energyKj: 500_000,
  protein: 100_000,
  fat: 100_000,
  saturatedFat: 100_000,
  carbohydrate: 100_000,
  sugar: 100_000,
  fibre: 100_000,
  salt: 100_000,
  water: 100_000,
  alcohol: 100_000,
} as const satisfies Record<keyof DiaryNutrients, number>;

const withinDiaryCaps = (items: readonly { nutrients: DiaryNutrients }[]) =>
  (Object.keys(DIARY_NUTRIENT_CAPS) as (keyof DiaryNutrients)[]).every(
    (key) => items.reduce((sum, item) => sum + (item.nutrients[key] ?? 0), 0) <= DIARY_NUTRIENT_CAPS[key],
  );

const ingredients = z
  .array(DishIngredient)
  .min(1)
  .max(RECIPE_MAX_INGREDIENTS)
  .refine(withinDiaryCaps, { message: 'The batch’s nutrients exceed what one diary entry can hold' })
  .meta({ description: 'Their summed nutrients stay within a diary entry’s caps, so the whole batch can be logged' });
const yieldServings = orNull(z.number().gt(0).max(100)).meta({ description: 'How many servings it makes' });
const yieldGrams = orNull(z.number().gt(0).max(50_000)).meta({
  description: 'The total weight it makes, cooked, in g',
});

export const RecipeData = z
  .strictObject({ name: text(200), ingredients, servings: yieldServings, totalGrams: yieldGrams })
  .meta({ id: 'RecipeData' });
export type RecipeData = z.output<typeof RecipeData>;

export const DishData = z
  .strictObject({
    recipeId: orNull(z.uuid()).meta({ description: 'The recipe it was cooked from; null for an ad hoc dish' }),
    name: text(200),
    ingredients,
    servings: yieldServings,
    totalGrams: yieldGrams,
    cookedOn: localDate.meta({ description: 'The day it was cooked, in the user’s time zone' }),
    finished: z
      .boolean()
      .default(false)
      .meta({ description: 'Off the leftovers without logging the rest (thrown or given away)' }),
  })
  .meta({ id: 'DishData' });
export type DishData = z.output<typeof DishData>;

export const FavouriteFoodData = z
  .strictObject({
    foodSource: DiaryFoodSource,
    foodRef,
    name: text(200).meta({ description: 'The food’s name when marked' }),
  })
  .meta({ id: 'FavouriteFoodData', description: 'One live favourite per food' });
export type FavouriteFoodData = z.output<typeof FavouriteFoodData>;

// REST views (task 3.3) for the web: devices write through the sync push, the web through these endpoints with the
// same payloads. `id` and `version` are the sync row's; edits and deletes name the version in `If-Match`.

const synced = { id: z.uuid(), version: z.int().min(1) };

export const CustomFood = z.object({ ...synced, ...CustomFoodData.shape }).meta({ id: 'CustomFood' });
export type CustomFood = z.output<typeof CustomFood>;
export const CustomFoodList = z
  .object({ items: z.array(CustomFood).meta({ description: 'By name' }) })
  .meta({ id: 'CustomFoodList' });
export type CustomFoodList = z.output<typeof CustomFoodList>;

export const FavouriteFood = z.object({ ...synced, ...FavouriteFoodData.shape }).meta({ id: 'FavouriteFood' });
export type FavouriteFood = z.output<typeof FavouriteFood>;
export const FavouriteFoodList = z
  .object({ items: z.array(FavouriteFood).meta({ description: 'By name' }) })
  .meta({ id: 'FavouriteFoodList' });
export type FavouriteFoodList = z.output<typeof FavouriteFoodList>;

export const DiaryEntry = z.object({ ...synced, ...DiaryEntryData.shape }).meta({ id: 'DiaryEntry' });
export type DiaryEntry = z.output<typeof DiaryEntry>;
export const WaterEntry = z.object({ ...synced, ...WaterEntryData.shape }).meta({ id: 'WaterEntry' });
export type WaterEntry = z.output<typeof WaterEntry>;

const total = z.number().min(0).nullable();
/** Sums of the entries' snapshots, without the per-entry caps; null where no entry has a value. */
export const DiaryTotals = z
  .object({
    energyKcal: total,
    energyKj: total,
    protein: total,
    fat: total,
    saturatedFat: total,
    carbohydrate: total,
    sugar: total,
    fibre: total,
    salt: total,
    water: total,
    alcohol: total,
  })
  .meta({ id: 'DiaryTotals' });
export type DiaryTotals = z.output<typeof DiaryTotals>;

export const DiaryDay = z
  .object({
    date: localDate,
    entries: z.array(DiaryEntry).meta({ description: 'By meal, then in logging order' }),
    water: z.array(WaterEntry).meta({ description: 'In logging order' }),
    totals: DiaryTotals,
    waterMl: z.number(),
  })
  .meta({ id: 'DiaryDay' });
export type DiaryDay = z.output<typeof DiaryDay>;

export const DiaryRecent = z
  .object({
    foodSource: DiaryFoodSource,
    foodRef: z.string(),
    name: z.string(),
    amount: z.number(),
    amountUnit: AmountUnit,
    servingUnit: z.enum(servingUnits).nullable(),
    servingCount: z.number().nullable(),
    nutrients: DiaryNutrients.meta({ description: 'Snapshot of the last logged amount' }),
    lastDate: localDate.meta({ description: 'Day of the last entry' }),
  })
  .meta({ id: 'DiaryRecent', description: 'A food as it was last logged, to log it again' });
export type DiaryRecent = z.output<typeof DiaryRecent>;
export const DiaryRecentList = z
  .object({ items: z.array(DiaryRecent).meta({ description: 'Most recently logged first, one per food' }) })
  .meta({ id: 'DiaryRecentList' });
export type DiaryRecentList = z.output<typeof DiaryRecentList>;

export const DIARY_RECENTS_MAX_LIMIT = 50;
export const DiaryRecentsQuery = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(DIARY_RECENTS_MAX_LIMIT).optional(),
    foodSource: DiaryFoodSource.optional(),
    foodRef: foodRef.optional(),
  })
  .refine((query) => (query.foodSource === undefined) === (query.foodRef === undefined), {
    message: 'foodSource and foodRef must be given together',
  });

// Recipes and dishes over REST (task 3.9). Operations a client (the web, later the AI chat's tools) calls: create and
// adjust recipes and dishes, cook a recipe, log a portion, add the rest, save a dish's ingredients as a recipe.

export const Recipe = z
  .object({ ...synced, ...RecipeData.shape, nutrients: DiaryTotals.meta({ description: 'The whole recipe’s totals' }) })
  .meta({ id: 'Recipe' });
export type Recipe = z.output<typeof Recipe>;
export const RecipeList = z
  .object({ items: z.array(Recipe).meta({ description: 'By name' }) })
  .meta({ id: 'RecipeList' });
export type RecipeList = z.output<typeof RecipeList>;

export const Dish = z
  .object({
    ...synced,
    ...DishData.shape,
    nutrients: DiaryTotals.meta({ description: 'The whole batch’s totals' }),
    remainingFraction: z
      .number()
      .min(0)
      .max(1)
      .meta({ description: 'The share not eaten yet: 1 minus the shares of the live diary entries of this dish' }),
  })
  .meta({ id: 'Dish' });
export type Dish = z.output<typeof Dish>;
export const DishList = z
  .object({ items: z.array(Dish).meta({ description: 'Most recently cooked first' }) })
  .meta({ id: 'DishList' });
export type DishList = z.output<typeof DishList>;

export const CookRecipe = z
  .strictObject({
    cookedOn: localDate,
    servings: z.number().gt(0).max(100).optional().meta({ description: 'Left out: the recipe’s' }),
    totalGrams: z.number().gt(0).max(50_000).optional().meta({ description: 'Cooked weight. Left out: the recipe’s' }),
  })
  .meta({ id: 'CookRecipe', description: 'A dish from the recipe, with a snapshot of its ingredients' });
export type CookRecipe = z.output<typeof CookRecipe>;

const portionTarget = { date: localDate, meal: DiaryMeal };

export const DishPortionRequest = z
  .strictObject({
    ...portionTarget,
    fraction: z.number().gt(0).max(1).optional().meta({ description: 'A share of the dish, e.g. 0.75' }),
    servings: z.number().gt(0).max(100).optional().meta({ description: 'Servings, for a dish with `servings`' }),
    grams: z.number().gt(0).max(50_000).optional().meta({ description: 'Grams, for a dish with a known weight' }),
  })
  .refine((p) => [p.fraction, p.servings, p.grams].filter((v) => v !== undefined).length === 1, {
    message: 'Exactly one of fraction, servings and grams',
  })
  .meta({ id: 'DishPortionRequest', description: 'Exactly one of `fraction`, `servings` and `grams`' });
export type DishPortionRequest = z.output<typeof DishPortionRequest>;

export const DishRestRequest = z.strictObject(portionTarget).meta({ id: 'DishRestRequest' });
export type DishRestRequest = z.output<typeof DishRestRequest>;

export const DishPortionResult = z
  .object({ entry: DiaryEntry, dish: Dish.meta({ description: 'The dish with its new remainder' }) })
  .meta({ id: 'DishPortionResult' });
export type DishPortionResult = z.output<typeof DishPortionResult>;

export const DishToRecipeRequest = z
  .strictObject({
    target: z.enum(['new', 'linked']).meta({
      description: '`new`: a new recipe, which the dish then links to. `linked`: overwrite the dish’s recipe',
    }),
    name: text(200).optional().meta({ description: 'For `new`; left out: the dish’s name' }),
  })
  .meta({ id: 'DishToRecipeRequest', description: 'Save a dish’s (adjusted) ingredients and yield as a recipe' });
export type DishToRecipeRequest = z.output<typeof DishToRecipeRequest>;

export const DishToRecipeResult = z.object({ recipe: Recipe, dish: Dish }).meta({ id: 'DishToRecipeResult' });
export type DishToRecipeResult = z.output<typeof DishToRecipeResult>;

// Combining logged foods into a dish afterwards (#675): the selected entries of one day become the ingredients of a
// new dish, and one entry eating the whole dish replaces them in one transaction, so the day's totals stay the same.
// The AI may suggest the dish's name (`DishTitleRequest`); the client sends the name the user confirmed.

export const COMBINE_ENTRIES_MAX = RECIPE_MAX_INGREDIENTS;

export const CombineEntriesRequest = z
  .strictObject({
    entries: z
      .array(
        z.strictObject({ id: z.uuid(), version: z.int().min(1).meta({ description: 'The version the client has' }) }),
      )
      .min(2)
      .max(COMBINE_ENTRIES_MAX)
      .refine((entries) => new Set(entries.map((e) => e.id)).size === entries.length, { message: 'Distinct entries' })
      .meta({
        description:
          'Two or more live entries of one day, each a food or a named amount (not a dish portion), in the order the dish lists them',
      }),
    name: text(200).meta({ description: 'The dish’s name' }),
    meal: DiaryMeal.meta({ description: 'The meal of the entry that replaces them' }),
  })
  .meta({ id: 'CombineEntriesRequest', description: 'Combine logged foods into a dish that replaces them' });
export type CombineEntriesRequest = z.output<typeof CombineEntriesRequest>;

export const CombineEntriesResult = z
  .object({
    dish: Dish.meta({ description: 'The new dish, eaten whole' }),
    entry: DiaryEntry.meta({ description: 'The entry that replaces the combined ones' }),
  })
  .meta({ id: 'CombineEntriesResult' });
export type CombineEntriesResult = z.output<typeof CombineEntriesResult>;

export const DishTitleRequest = z
  .strictObject({
    names: z
      .array(text(200))
      .min(1)
      .max(COMBINE_ENTRIES_MAX)
      .meta({ description: 'The foods’ names, the only thing sent to the AI provider' }),
  })
  .meta({ id: 'DishTitleRequest' });
export type DishTitleRequest = z.output<typeof DishTitleRequest>;

export const DishTitleSuggestion = z
  .object({
    title: z.string().min(1).max(200),
    source: z.enum(['ai', 'fallback']).meta({
      description:
        '`ai`: the model suggested it. `fallback`: the first food names, when AI is off, not consented, over quota or failed',
    }),
  })
  .meta({ id: 'DishTitleSuggestion', description: 'A suggested dish name; the user can edit it before saving' });
export type DishTitleSuggestion = z.output<typeof DishTitleSuggestion>;
