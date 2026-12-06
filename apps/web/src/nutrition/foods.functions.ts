import { type Food, type FoodSearchResult, getFood, searchFoods } from '@enduva/api-client';
import { FoodLocale, FoodSource } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The food catalog (`/v1/foods`, task 3.1): search across the datasets and one food's details. Catalog data is not
// personal, so nothing here needs the consent.

const SearchInput = z.object({ userId: z.uuid(), locale: FoodLocale, q: z.string().trim().min(1).max(100) });
const FoodInput = z.object({
  userId: z.uuid(),
  locale: FoodLocale,
  source: FoodSource,
  ref: z.string().min(1).max(64),
});

export const searchFoodCatalog = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof SearchInput>) => SearchInput.parse(input))
  .handler(({ context, data: { userId, locale, q } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/foods',
      (options) => searchFoods({ q, locale, limit: 30 }, options),
      200,
      (res) => res.data as FoodSearchResult,
    ),
  );

export const getFoodDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof FoodInput>) => FoodInput.parse(input))
  .handler(({ context, data: { userId, locale, source, ref } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/foods/{source}/{ref}',
      (options) => getFood(source, ref, { locale }, options),
      200,
      (res) => res.data as Food,
    ),
  );
