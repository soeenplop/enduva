import { deleteWorkout, getWorkout, listWorkouts, type Workout, type WorkoutList } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// Strength workouts over REST (task 2.2c) for the workout history (task 2.4e). Workouts are health data (Art. 9 GDPR),
// but reading and deleting them works without the consent; only new ones need it. Devices write through the sync push.

const PAGE_SIZE = 30;

const PageInput = z.object({ userId: z.uuid(), offset: z.int().min(0).max(100_000).optional() });
const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });

/** One page of the history, newest first. */
export const getWorkoutPage = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PageInput>) => PageInput.parse(input))
  .handler(({ context, data: { userId, offset } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/workouts',
      (options) => listWorkouts({ limit: PAGE_SIZE, ...(offset !== undefined && { offset }) }, options),
      200,
      (res) => res.data as WorkoutList,
    ),
  );

/** The workout with its exercises and sets in order. */
export const getWorkoutDetail = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/workouts/{id}',
      (o) => getWorkout(id, o),
      200,
      (res) => res.data as Workout,
    ),
  );

/** Deletes the workout with its exercises and sets (tombstones that devices pull). */
export const removeWorkout = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/workouts/{id}',
      (o) => deleteWorkout(id, o),
      204,
      () => true as const,
    ),
  );
