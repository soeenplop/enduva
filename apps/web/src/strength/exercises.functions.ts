import {
  type Exercise,
  type ExerciseList,
  type ListExercisesParams,
  getExercise,
  listExercises,
} from '@enduva/api-client';
import { ExerciseEquipment, ExerciseLocale, ExerciseMuscle } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// The exercise library (`/v1/exercises`, task 2.1) for the exercise browser (task 2.4): search in de/en and details,
// the library's and the user's custom exercises. Exercises are not health data, so nothing here needs the consent.

/** Drops absent query parameters (the client takes no `undefined`). */
const defined = (params: object) => Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));

/** Items per list page. */
const PAGE_SIZE = 50;

const ListInput = z.object({
  userId: z.uuid(),
  locale: ExerciseLocale,
  q: z.string().trim().min(1).max(100).optional(),
  muscle: ExerciseMuscle.optional(),
  equipment: ExerciseEquipment.optional(),
  offset: z.int().min(0).max(10_000).optional(),
});
const IdInput = z.object({ userId: z.uuid(), id: z.uuid(), locale: ExerciseLocale });

/** One page of the search, sorted by name. */
export const searchExercises = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ListInput>) => ListInput.parse(input))
  .handler(({ context, data: { userId, ...params } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/exercises',
      (options) => listExercises({ ...(defined(params) as ListExercisesParams), limit: PAGE_SIZE }, options),
      200,
      (res) => res.data as ExerciseList,
    ),
  );

/** One exercise with aliases and instructions. */
export const getExerciseDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id, locale } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/exercises/{id}',
      (options) => getExercise(id, { locale }, options),
      200,
      (res) => res.data as Exercise,
    ),
  );
