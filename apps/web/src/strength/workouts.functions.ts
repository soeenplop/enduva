import {
  deleteWorkout,
  getWorkout,
  listWorkouts,
  syncPush,
  type SyncPushResponse,
  type Workout,
  type WorkoutIndex,
  type WorkoutList,
  listWorkoutIndex,
} from '@enduva/api-client';
import { SYNC_PUSH_MAX, SyncUpsert } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// Strength workouts over REST (task 2.2c) for the workout history (task 2.4e). Workouts are health data (Art. 9 GDPR):
// reading them needs the consent (`consent_required`), deleting doesn't, and the index (ids and start times) lists
// what there is to delete without it. Devices, and the web logger (task 2.5), write through the sync push.

const PAGE_SIZE = 30;

const PageInput = z.object({ userId: z.uuid(), offset: z.int().min(0).max(100_000).optional() });
const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const PushInput = z.object({ userId: z.uuid(), mutations: z.array(SyncUpsert).min(1).max(SYNC_PUSH_MAX) });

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

/** One page of the index (ids and start times), newest first. Works without the health-data consent. */
export const getWorkoutIndexPage = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PageInput>) => PageInput.parse(input))
  .handler(({ context, data: { userId, offset } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/workouts/index',
      (options) => listWorkoutIndex({ limit: PAGE_SIZE, ...(offset !== undefined && { offset }) }, options),
      200,
      (res) => res.data as WorkoutIndex,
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

/**
 * Sends creates or the final versioned workout update through sync push. Answers each mutation's status,
 * or for a rejected one its reason (e.g. `consent_required`).
 */
export const pushWorkout = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PushInput>) => PushInput.parse(input))
  .handler(({ context, data: { userId, mutations } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/sync/push',
      // The contract's optional fields are `?: T | undefined`; the generated client's are `?: T`.
      (o) => syncPush({ mutations: mutations as Parameters<typeof syncPush>[0]['mutations'] }, {}, o),
      200,
      (res) =>
        (res.data as SyncPushResponse).results.map((r) =>
          r.status === 'rejected' ? (r.reason ?? 'rejected') : r.status,
        ),
    ),
  );
