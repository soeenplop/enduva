import type { DiaryFoodSource, FoodLocale, FoodSource } from '@enduva/api-client';
import { queryOptions } from '@tanstack/react-query';
import { read, readHealth } from '../strength/queries';
import { getWeights, getWeightTrend } from './body.functions';
import { getCustomFoods, getDay, getEntry, getFavourites, getLastLoggedFood, getRecents } from './diary.functions';
import { getDishDetail, getLeftovers, getRecipeDetail, getRecipes } from './dishes.functions';
import { getGoal, getTargets } from './goal.functions';
import { getFoodDetail, searchFoodCatalog } from './foods.functions';
import { getMedications } from './medication.functions';

/** The food search, keyed by account and locale (names come in the page's language). */
export const foodSearchQuery = (userId: string, locale: FoodLocale, q: string) =>
  queryOptions({
    queryKey: ['foods', userId, locale, 'search', q],
    queryFn: ({ signal }) => read(searchFoodCatalog({ data: { userId, locale, q }, signal })),
    // A profile edit on another device can change the market between searches.
    staleTime: 0,
    gcTime: 0,
  });

export const foodQuery = (userId: string, locale: FoodLocale, source: FoodSource, ref: string) =>
  queryOptions({
    queryKey: ['foods', userId, locale, 'detail', source, ref],
    queryFn: ({ signal }) => read(getFoodDetail({ data: { userId, locale, source, ref }, signal })),
    staleTime: 5 * 60_000,
  });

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

/** The user's recipes (task 3.9), by name. Under ['diary', userId], so dish and diary writes refresh it. */
export const recipesQuery = (userId: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'recipes'],
    queryFn: ({ signal }) => read(getRecipes({ data: { userId }, signal })),
  });

export const recipeQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'recipe', id],
    queryFn: ({ signal }) => read(getRecipeDetail({ data: { userId, id }, signal })),
  });

/** A dish with what it has left; health data. */
export const dishQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'dish', id],
    queryFn: ({ signal }) => readHealth(getDishDetail({ data: { userId, id }, signal })),
  });

/** Dishes with something left; health data. */
export const leftoversQuery = (userId: string) =>
  queryOptions({
    queryKey: ['diary', userId, 'leftovers'],
    queryFn: ({ signal }) => readHealth(getLeftovers({ data: { userId }, signal })),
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
    queryFn: ({ signal }) => readHealth(getGoal({ data: { userId }, signal })),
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
    queryFn: ({ signal }) => readHealth(getMedications({ data: { userId }, signal })),
  });
