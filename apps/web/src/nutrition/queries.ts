import type { FoodLocale, FoodSource } from '@enduva/api-client';
import { queryOptions } from '@tanstack/react-query';
import { read } from '../strength/queries';
import { getFoodDetail, searchFoodCatalog } from './foods.functions';

/** The food search, keyed by account and locale (names come in the page's language). */
export const foodSearchQuery = (userId: string, locale: FoodLocale, q: string) =>
  queryOptions({
    queryKey: ['foods', userId, locale, 'search', q],
    queryFn: ({ signal }) => read(searchFoodCatalog({ data: { userId, locale, q }, signal })),
    staleTime: 5 * 60_000,
  });

export const foodQuery = (userId: string, locale: FoodLocale, source: FoodSource, ref: string) =>
  queryOptions({
    queryKey: ['foods', userId, locale, 'detail', source, ref],
    queryFn: ({ signal }) => read(getFoodDetail({ data: { userId, locale, source, ref }, signal })),
    staleTime: 5 * 60_000,
  });
