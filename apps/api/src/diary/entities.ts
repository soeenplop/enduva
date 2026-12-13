import {
  CustomFoodData,
  DiaryEntryData,
  DishData,
  FavouriteFoodData,
  RecipeData,
  WaterEntryData,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';

import { hasActiveConsent } from '../consent/consent.js';
import type { SyncEntity } from '../sync/entity.js';

// The synced diary entities (task 3.3, 03-domain-model → Nutrition). Diary and water entries are health data:
// creating, editing or restoring one needs an active `health_data` consent (task 0.13a), a delete doesn't. Custom
// foods, favourites and recipes describe foods, not the user, like routines; a dish (a cooked batch, task 3.9) is part
// of the diary and health data like the entries that eat it. Nutrients and servings go to jsonb columns as
// JSON text: a JavaScript array would be sent as a Postgres array.

const healthData = {
  healthData: true,
  admit: async (tx: Transaction, op: string) =>
    op === 'delete' || (await hasActiveConsent(tx, 'health_data')) ? undefined : 'consent_required',
} as const satisfies Pick<SyncEntity, 'healthData' | 'admit'>;

export const CUSTOM_FOOD_COLUMNS = {
  name: 'name',
  brand: 'brand',
  basis: 'basis',
  nutrients: 'nutrients',
  servings: 'servings',
  origin: 'origin',
} as const satisfies Record<keyof CustomFoodData, string>;

export const DIARY_ENTRY_COLUMNS = {
  date: 'date',
  meal: 'meal',
  foodSource: 'food_source',
  foodRef: 'food_ref',
  name: 'name',
  amount: 'amount',
  amountUnit: 'amount_unit',
  servingUnit: 'serving_unit',
  servingCount: 'serving_count',
  nutrients: 'nutrients',
  source: 'source',
  dishId: 'dish_id',
  dishFraction: 'dish_fraction',
} as const satisfies Record<keyof DiaryEntryData, string>;

export const RECIPE_COLUMNS = {
  name: 'name',
  ingredients: 'ingredients',
  servings: 'servings',
  totalGrams: 'total_grams',
} as const satisfies Record<keyof RecipeData, string>;

export const DISH_COLUMNS = {
  recipeId: 'recipe_id',
  name: 'name',
  ingredients: 'ingredients',
  servings: 'servings',
  totalGrams: 'total_grams',
  cookedOn: 'cooked_on',
  finished: 'finished',
} as const satisfies Record<keyof DishData, string>;

export const WATER_ENTRY_COLUMNS = { date: 'date', amountMl: 'amount_ml' } as const satisfies Record<
  keyof WaterEntryData,
  string
>;

export const FAVOURITE_FOOD_COLUMNS = {
  foodSource: 'food_source',
  foodRef: 'food_ref',
  name: 'name',
} as const satisfies Record<keyof FavouriteFoodData, string>;

export const customFoodEntity: SyncEntity = {
  name: 'custom_food',
  table: { schema: 'app', name: 'custom_foods' },
  payload: CustomFoodData.transform((data) => ({
    ...data,
    nutrients: JSON.stringify(data.nutrients),
    servings: JSON.stringify(data.servings),
  })),
  columns: CUSTOM_FOOD_COLUMNS,
};

export const diaryEntryEntity: SyncEntity = {
  name: 'diary_entry',
  table: { schema: 'app', name: 'diary_entries' },
  payload: DiaryEntryData.transform((data) => ({ ...data, nutrients: JSON.stringify(data.nutrients) })),
  columns: DIARY_ENTRY_COLUMNS,
  ...healthData,
  // Builds from before task 3.9 refuse unknown keys; they get and keep entries without the dish link.
  gated: { feature: 'dishes', fields: ['dishId', 'dishFraction'] },
};

export const waterEntryEntity: SyncEntity = {
  name: 'water_entry',
  table: { schema: 'app', name: 'water_entries' },
  payload: WaterEntryData,
  columns: WATER_ENTRY_COLUMNS,
  ...healthData,
};

export const favouriteFoodEntity: SyncEntity = {
  name: 'favourite_food',
  table: { schema: 'app', name: 'favourite_foods' },
  payload: FavouriteFoodData,
  columns: FAVOURITE_FOOD_COLUMNS,
};

export const recipeEntity: SyncEntity = {
  name: 'recipe',
  table: { schema: 'app', name: 'recipes' },
  payload: RecipeData.transform((data) => ({ ...data, ingredients: JSON.stringify(data.ingredients) })),
  columns: RECIPE_COLUMNS,
};

export const dishEntity: SyncEntity = {
  name: 'dish',
  table: { schema: 'app', name: 'dishes' },
  payload: DishData.transform((data) => ({ ...data, ingredients: JSON.stringify(data.ingredients) })),
  columns: DISH_COLUMNS,
  ...healthData,
};

export const DIARY_ENTITIES: readonly SyncEntity[] = [
  customFoodEntity,
  diaryEntryEntity,
  waterEntryEntity,
  favouriteFoodEntity,
  recipeEntity,
  dishEntity,
];
