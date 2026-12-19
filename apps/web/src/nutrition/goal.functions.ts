import {
  deleteNutritionGoal,
  getNutritionGoal,
  getNutritionTargets,
  type NutritionGoal,
  type NutritionTargets,
  putNutritionGoal,
} from '@enduva/api-client';
import { NutritionGoalData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The nutrition goal and the day's targets (task 3.5) for the diary (task 3.6). Setting the goal and reading the
// targets need the `health_data` consent (`consent_required`); reading the goal doesn't. No goal yet is `not_found`.

const UserInput = z.object({ userId: z.uuid() });
const DayInput = z.object({ userId: z.uuid(), date: z.iso.date() });
const GoalInput = z.object({ userId: z.uuid(), goal: NutritionGoalData });

export const getGoal = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/nutrition/goal',
      (o) => getNutritionGoal(o),
      200,
      (res) => res.data as NutritionGoal,
    ),
  );

export const saveGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof GoalInput>) => GoalInput.parse(input))
  .handler(({ context, data: { userId, goal } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/nutrition/goal',
      (o) => putNutritionGoal(goal as Parameters<typeof putNutritionGoal>[0], o),
      200,
      (res) => res.data as NutritionGoal,
    ),
  );

/** The day's kcal and macro targets, or what is missing to compute them. */
export const getTargets = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DayInput>) => DayInput.parse(input))
  .handler(({ context, data: { userId, date } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/nutrition/targets',
      (o) => getNutritionTargets({ date }, o),
      200,
      (res) => res.data as NutritionTargets,
    ),
  );

export const removeGoal = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/nutrition/goal',
      (o) => deleteNutritionGoal(o),
      204,
      () => true as const,
    ),
  );
