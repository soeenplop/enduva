import type { DiaryFoodSource, FoodLocale, FoodSource } from '@enduva/api-client';
import { queryOptions } from '@tanstack/react-query';
import type { Outcome } from '../strength/outcome';
import { type Read, read } from '../strength/queries';
import { getWeights, getWeightTrend } from './body.functions';
import { getCustomFoods, getDay, getEntry, getFavourites, getLastLoggedFood, getRecents } from './diary.functions';
import { getGoal, getTargets } from './goal.functions';
import { getFoodDetail, searchFoodCatalog } from './foods.functions';
import { getMedications } from './medication.functions';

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

/**
 * A health-data read's answer: like `read`, plus `consent_required` when the user hasn't agreed to the processing of
 * health data, so the page can say so instead of failing.
 */
export async function readHealth<T>(call: Promise<Outcome<T>>): Promise<Read<T> | 'consent_required'> {
  const outcome = await call;
  if (!outcome.ok && outcome.error === 'consent_required') return 'consent_required';
  return read(Promise.resolve(outcome));
}

/** The loaded value, or undefined while loading or for any other answer. */
export const loaded = <T extends object>(data: T | string | null | undefined): T | undefined =>
  typeof data === 'object' && data !== null ? data : undefined;

// Everything under ['diary', userId] is refreshed after a diary write.

export const diaryDayQuery = (userId: string, date: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'day', date],
    queryFn: ({ signal }) => readHealth(getDay({ data: { userId, date }, signal })),
  });

export const diaryRecentsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'recents'],
    queryFn: ({ signal }) => readHealth(getRecents({ data: { userId }, signal })),
  });

export const diaryLastLoggedQuery = (userId: string, foodSource: DiaryFoodSource, foodRef: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'last-logged', foodSource, foodRef],
    queryFn: ({ signal }) => readHealth(getLastLoggedFood({ data: { userId, foodSource, foodRef }, signal })),
    gcTime: 0,
    retry: false,
  });

export const diaryEntryQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'entry', id],
    queryFn: ({ signal }) => readHealth(getEntry({ data: { userId, id }, signal })),
  });

export const favouritesQuery = (userId: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'favourites'],
    queryFn: ({ signal }) => read(getFavourites({ data: { userId }, signal })),
  });

export const customFoodsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'custom-foods'],
    queryFn: ({ signal }) => read(getCustomFoods({ data: { userId }, signal })),
  });

export const weightsQuery = (userId: string, from: string, to: string) =>
  queryOptions({
    queryKey: ['body', userId, 'weights', from, to],
    queryFn: ({ signal }) => readHealth(getWeights({ data: { userId, from, to }, signal })),
  });

export const weightTrendQuery = (userId: string, from: string, to: string) =>
  queryOptions({
    queryKey: ['body', userId, 'trend', from, to],
    queryFn: ({ signal }) => readHealth(getWeightTrend({ data: { userId, from, to }, signal })),
  });

/** The nutrition goal; `not_found` until one is set. */
export const goalQuery = (userId: string) =>
  queryOptions({
    queryKey: ['targets', userId, 'goal'],
    queryFn: ({ signal }) => read(getGoal({ data: { userId }, signal })),
  });

/** A day's targets. Under ['targets', userId], which every diary, body and goal write refreshes (see `useWrite`). */
export const targetsQuery = (userId: string, date: string) =>
  queryOptions({
    queryKey: ['targets', userId, 'day', date],
    queryFn: ({ signal }) => readHealth(getTargets({ data: { userId, date }, signal })),
  });

/** The medication periods (#488). Under ['targets', userId], so a period's change refreshes the targets too. */
export const medicationsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['targets', userId, 'medications'],
    queryFn: ({ signal }) => read(getMedications({ data: { userId }, signal })),
  });
