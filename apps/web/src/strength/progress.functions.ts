import { type ExerciseProgress, getExerciseProgress } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from './api.server';

// An exercise's progress (task 2.10): per-workout bests and records. Like the workout history, reading works without
// the health-data consent.

const Input = z.object({ userId: z.uuid(), id: z.uuid() });

export const getProgress = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof Input>) => Input.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/exercises/{id}/progress',
      (o) => getExerciseProgress(id, o),
      200,
      (res) => res.data as ExerciseProgress,
    ),
  );
