import {
  listPlannedSessions,
  listPlans,
  type PlannedSession,
  type PlannedSessionList,
  type TrainingPlanList,
  updatePlannedSession,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The plan calendar's REST calls (task 4.3, ADR-0009): a week of planned sessions of the active plans, and the edits it
// offers (move to another day, skip, reopen). Plans hold no health data: no consent needed.

const Day = z.iso.date();
const WeekInput = z.object({ userId: z.uuid(), from: Day, to: Day });
const UpdateInput = z.object({
  userId: z.uuid(),
  id: z.uuid(),
  change: z.union([z.strictObject({ date: Day }), z.strictObject({ status: z.enum(['planned', 'skipped']) })]),
});

export interface PlanWeek {
  /** Whether the user has an active plan at all (the empty state differs from an empty week). */
  readonly hasPlan: boolean;
  readonly sessions: PlannedSession[];
}

/** The sessions of the user's active plans from `from` to `to`, by day, then order. */
export const getPlanWeek = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof WeekInput>) => WeekInput.parse(input))
  .handler(async ({ context, data: { userId, from, to } }) => {
    const [plans, sessions] = await Promise.all([
      callApi(context.session, userId, 'GET /v1/plans', listPlans, 200, (res) => res.data as TrainingPlanList),
      callApi(
        context.session,
        userId,
        'GET /v1/planned-sessions',
        (o) => listPlannedSessions({ from, to }, o),
        200,
        (res) => res.data as PlannedSessionList,
      ),
    ]);
    if (!plans.ok) return plans;
    if (!sessions.ok) return sessions;
    const week: PlanWeek = {
      hasPlan: plans.data.items.some((plan) => plan.status === 'active'),
      sessions: sessions.data.items,
    };
    return { ok: true as const, data: week };
  });

/** Moves the session to another day, skips it or reopens it. */
export const updatePlanSession = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UpdateInput>) => UpdateInput.parse(input))
  .handler(({ context, data: { userId, id, change } }) =>
    callApi(
      context.session,
      userId,
      'PATCH /v1/planned-sessions/{id}',
      (o) => updatePlannedSession(id, change, o),
      200,
      (res) => res.data as PlannedSession,
    ),
  );
