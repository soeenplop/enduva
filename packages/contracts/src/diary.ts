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
  })
  .refine((e) => (e.foodSource === null) === (e.foodRef === null), { message: 'foodSource needs foodRef' })
  .refine((e) => e.foodSource === null || (e.name !== null && e.amount !== null), {
    message: 'A food needs name and amount',
  })
  .refine((e) => (e.amount === null) === (e.amountUnit === null), { message: 'amount needs amountUnit' })
  .refine((e) => (e.servingUnit === null) === (e.servingCount === null), { message: 'servingUnit needs servingCount' })
  .meta({ id: 'DiaryEntryData' });
export type DiaryEntryData = z.output<typeof DiaryEntryData>;

export const WaterEntryData = z
  .strictObject({ date: localDate, amountMl: z.number().gt(0).max(5000) })
  .meta({ id: 'WaterEntryData' });
export type WaterEntryData = z.output<typeof WaterEntryData>;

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
