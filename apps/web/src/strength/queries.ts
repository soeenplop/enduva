import type { ExerciseEquipment, ExerciseLocale, ExerciseMuscle } from '@enduva/api-client';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { analysisPollInterval } from '../activities/analysis';
import { getWorkoutAnalysisState } from '../activities/analysis.functions';
import type { Outcome, StrengthError } from './outcome';
import { getExerciseDetail, searchExercises } from './exercises.functions';
import { getProgress } from './progress.functions';
import { getRoutineDetail, getRoutineOverview } from './routines.functions';
import { getWorkoutDetail, getWorkoutIndexPage, getWorkoutPage } from './workouts.functions';

/**
 * A read's answer for a page: the data, `not_found`, or what `useAccountGuard` follows (null when signed out,
 * `account_changed`). An unreachable API throws, so the query fails and the page offers a retry.
 */
export type Read<T> = T | 'not_found' | 'account_changed' | null;

export async function read<T>(call: Promise<Outcome<T>>): Promise<Read<T>> {
  const outcome = await call;
  if (outcome.ok) return outcome.data;
  if (outcome.error === 'signed_out') return null;
  if (outcome.error === 'account_changed' || outcome.error === 'not_found') return outcome.error;
  throw new Error(`Strength API ${outcome.error}`);
}

/**
 * A health-data read's answer: like `read`, plus `consent_required` when the user hasn't agreed to the processing of
 * health data, so the page can say so instead of failing.
 */
export async function readHealth<T>(call: Promise<Outcome<T>>): Promise<Read<T> | 'consent_required'> {
  const outcome = await call;
  if (!outcome.ok && outcome.error === 'consent_required') return 'consent_required';
  return read(Promise.resolve(outcome));
}

/** A failed server function call (network, refused input) counts as `unavailable`. */
export const settle = <T>(call: Promise<Outcome<T>>): Promise<Outcome<T>> =>
  call.catch((): Outcome<T> => ({ ok: false, error: 'unavailable' }));

/** Follows a write's session error like `useAccountGuard` does for reads; true if the page is leaving. */
export function leaveOnSessionError(error: StrengthError, redirectTo: string): boolean {
  if (error === 'account_changed') window.location.reload();
  else if (error === 'signed_out') window.location.assign(`/sign-in?redirect=${encodeURIComponent(redirectTo)}`);
  else return false;
  return true;
}

export interface ExerciseFilters {
  readonly q?: string | undefined;
  readonly muscle?: ExerciseMuscle | undefined;
  readonly equipment?: ExerciseEquipment | undefined;
}

const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

/** The exercise search, page by page, keyed by account and locale (the names come in the page's language). */
export const exercisePagesQuery = (userId: string, locale: ExerciseLocale, filters: ExerciseFilters) =>
  infiniteQueryOptions({
    queryKey: ['exercises', userId, locale, 'pages', defined(filters)],
    queryFn: ({ pageParam }) =>
      read(
        searchExercises({
          data: { userId, locale, ...defined(filters), ...(pageParam !== undefined && { offset: pageParam }) },
        }),
      ),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      typeof last === 'object' && last !== null ? (last.nextOffset ?? undefined) : undefined,
  });

export const exerciseQuery = (userId: string, locale: ExerciseLocale, id: string) =>
  queryOptions({
    queryKey: ['exercises', userId, locale, 'detail', id],
    queryFn: () => read(getExerciseDetail({ data: { userId, id, locale } })),
  });

/** The user's routine folders and routines. */
export const routineOverviewQuery = (userId: string) =>
  queryOptions({
    queryKey: ['routines', userId, 'overview'],
    queryFn: () => read(getRoutineOverview({ data: { userId } })),
  });

export const routineQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['routines', userId, 'detail', id],
    queryFn: () => read(getRoutineDetail({ data: { userId, id } })),
  });

/** The workout history, page by page. */
export const workoutPagesQuery = (userId: string) =>
  infiniteQueryOptions({
    queryKey: ['workouts', userId, 'pages'],
    queryFn: ({ pageParam }) =>
      readHealth(getWorkoutPage({ data: { userId, ...(pageParam !== undefined && { offset: pageParam }) } })),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      typeof last === 'object' && last !== null ? (last.nextOffset ?? undefined) : undefined,
  });

export const workoutQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['workouts', userId, 'detail', id],
    queryFn: () => readHealth(getWorkoutDetail({ data: { userId, id } })),
  });

/** The index (ids and start times), page by page: what the history lists without the health-data consent. */
export const workoutIndexQuery = (userId: string) =>
  infiniteQueryOptions({
    queryKey: ['workouts', userId, 'index'],
    queryFn: ({ pageParam }) =>
      read(getWorkoutIndexPage({ data: { userId, ...(pageParam !== undefined && { offset: pageParam }) } })),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      typeof last === 'object' && last !== null ? (last.nextOffset ?? undefined) : undefined,
  });

/** The workout's AI analysis (#520), polled while it is being written; under `workouts`, so a delete drops it. */
export const workoutAnalysisQuery = (userId: string, workoutId: string) =>
  queryOptions({
    queryKey: ['workouts', userId, 'analysis', workoutId],
    queryFn: () => getWorkoutAnalysisState({ data: { userId, workoutId } }),
    refetchInterval: (query) => analysisPollInterval(query.state.data),
  });

/** An exercise's per-workout bests and records; under `workouts`, so logging or deleting a workout refreshes it. */
export const exerciseProgressQuery = (userId: string, exerciseId: string) =>
  queryOptions({
    queryKey: ['workouts', userId, 'progress', exerciseId],
    queryFn: () => readHealth(getProgress({ data: { userId, id: exerciseId } })),
  });
