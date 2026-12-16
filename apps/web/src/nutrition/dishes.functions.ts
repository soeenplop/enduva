import {
  combineDiaryEntries,
  type CombineEntriesResult,
  cookRecipe,
  createDish,
  createRecipe,
  deleteDish,
  deleteRecipe,
  type Dish,
  type DishList,
  type DishPortionResult,
  type DishToRecipeResult,
  getDish,
  getRecipe,
  listLeftovers,
  listRecipes,
  logDishPortion,
  logDishRest,
  type Recipe,
  type RecipeList,
  replaceDish,
  replaceRecipe,
  saveDishAsRecipe,
  suggestDishTitle,
  type DishTitleSuggestion,
} from '@enduva/api-client';
import {
  CombineEntriesRequest,
  CookRecipe,
  DishData,
  DishPortionRequest,
  DishRestRequest,
  DishTitleRequest,
  DishToRecipeRequest,
  RecipeData,
} from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// Recipes and dishes over REST (task 3.9) for the recipe pages and dish logging. Dishes are health data like diary
// entries: without the `health_data` consent their reads and writes answer `consent_required`. Logging a portion or
// the rest answers `exceeds_remainder` when the dish has less left.

const UserInput = z.object({ userId: z.uuid() });
const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const VersionInput = IdInput.extend({ version: z.int().min(1) });
const RecipeInput = z.object({ userId: z.uuid(), recipe: RecipeData });
const ReplaceRecipeInput = VersionInput.extend({ recipe: RecipeData });
const CookInput = IdInput.extend({ cook: CookRecipe });
const DishInput = z.object({ userId: z.uuid(), dish: DishData });
const ReplaceDishInput = VersionInput.extend({ dish: DishData });
const PortionInput = IdInput.extend({ portion: DishPortionRequest });
const RestInput = IdInput.extend({ target: DishRestRequest });
const ToRecipeInput = IdInput.extend({ request: DishToRecipeRequest });

const ifMatch = (version: number) => ({ 'If-Match': `"${version}"` });
// The contracts' parsed payloads and the generated client's types describe the same JSON (see diary.functions.ts).
type Payload<F extends (...args: never[]) => unknown, I extends number = 0> = Parameters<F>[I];

export const getRecipes = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/recipes',
      (o) => listRecipes(o),
      200,
      (res) => res.data as RecipeList,
    ),
  );

export const getRecipeDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/recipes/{id}',
      (o) => getRecipe(id, o),
      200,
      (res) => res.data as Recipe,
    ),
  );

export const addRecipe = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RecipeInput>) => RecipeInput.parse(input))
  .handler(({ context, data: { userId, recipe } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/recipes',
      (o) => createRecipe(recipe as Payload<typeof createRecipe>, o),
      201,
      (res) => res.data as Recipe,
    ),
  );

export const editRecipe = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReplaceRecipeInput>) => ReplaceRecipeInput.parse(input))
  .handler(({ context, data: { userId, id, version, recipe } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/recipes/{id}',
      (o) => replaceRecipe(id, recipe as Payload<typeof replaceRecipe, 1>, ifMatch(version), o),
      200,
      (res) => res.data as Recipe,
    ),
  );

export const removeRecipe = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/recipes/{id}',
      (o) => deleteRecipe(id, ifMatch(version), o),
      204,
      () => true as const,
    ),
  );

/** A dish from the recipe, with a snapshot of its ingredients. */
export const cook = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CookInput>) => CookInput.parse(input))
  .handler(({ context, data: { userId, id, cook: body } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/recipes/{id}/dishes',
      (o) => cookRecipe(id, body as Payload<typeof cookRecipe, 1>, o),
      201,
      (res) => res.data as Dish,
    ),
  );

export const getDishDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/dishes/{id}',
      (o) => getDish(id, o),
      200,
      (res) => res.data as Dish,
    ),
  );

/** An ad hoc dish, without a recipe. */
export const addDish = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DishInput>) => DishInput.parse(input))
  .handler(({ context, data: { userId, dish } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/dishes',
      (o) => createDish(dish as Payload<typeof createDish>, o),
      201,
      (res) => res.data as Dish,
    ),
  );

/** Adjusts a dish (ingredients, amounts, yield) or finishes it. */
export const editDish = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ReplaceDishInput>) => ReplaceDishInput.parse(input))
  .handler(({ context, data: { userId, id, version, dish } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/dishes/{id}',
      (o) => replaceDish(id, dish as Payload<typeof replaceDish, 1>, ifMatch(version), o),
      200,
      (res) => res.data as Dish,
    ),
  );

export const removeDish = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof VersionInput>) => VersionInput.parse(input))
  .handler(({ context, data: { userId, id, version } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/dishes/{id}',
      (o) => deleteDish(id, ifMatch(version), o),
      204,
      () => true as const,
    ),
  );

export const logPortion = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PortionInput>) => PortionInput.parse(input))
  .handler(({ context, data: { userId, id, portion } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/dishes/{id}/portions',
      (o) => logDishPortion(id, portion as Payload<typeof logDishPortion, 1>, o),
      201,
      (res) => res.data as DishPortionResult,
    ),
  );

/** Logs what is left of the dish. */
export const logRest = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RestInput>) => RestInput.parse(input))
  .handler(({ context, data: { userId, id, target } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/dishes/{id}/rest',
      (o) => logDishRest(id, target, o),
      201,
      (res) => res.data as DishPortionResult,
    ),
  );

/** Saves the dish's ingredients and yield as a new recipe, or over its linked one. */
export const saveAsRecipe = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ToRecipeInput>) => ToRecipeInput.parse(input))
  .handler(({ context, data: { userId, id, request } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/dishes/{id}/recipe',
      (o) => saveDishAsRecipe(id, request as Payload<typeof saveDishAsRecipe, 1>, o),
      200,
      (res) => res.data as DishToRecipeResult,
    ),
  );

export const getLeftovers = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/diary/leftovers',
      (o) => listLeftovers(o),
      200,
      (res) => res.data as DishList,
    ),
  );

const CombineInput = z.object({ userId: z.uuid(), request: CombineEntriesRequest });
const TitleInput = z.object({ userId: z.uuid(), request: DishTitleRequest });

/**
 * Combines logged foods into a dish (#675): one entry of the new dish replaces them, so the day's totals stay the same.
 * `conflict` when an entry changed meanwhile, `not_found` when one is gone.
 */
export const combineEntries = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CombineInput>) => CombineInput.parse(input))
  .handler(({ context, data: { userId, request } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/dishes/from-entries',
      (o) => combineDiaryEntries(request, o),
      201,
      (res) => res.data as CombineEntriesResult,
    ),
  );

/** A name for the dish: the AI's with its consent, else the first food names (the server decides). */
export const dishTitle = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof TitleInput>) => TitleInput.parse(input))
  .handler(({ context, data: { userId, request } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/ai/nutrition/dish-titles',
      (o) => suggestDishTitle(request, o),
      200,
      (res) => res.data as DishTitleSuggestion,
    ),
  );
