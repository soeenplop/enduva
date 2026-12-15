import {
  getPlan,
  listPlannedSessions,
  listPlans,
  type PlanAdaptation,
  type PlannedSession,
  type PlannedSessionList,
  type TrainingPlanDetail,
  type TrainingPlanList,
  updatePlannedSession,
} from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The plan calendar's REST calls (task 4.3, ADR-0009): a week of planned sessions of the active plans, and the edits it
// offers (move to another day, skip, reopen). Plans hold no health data: no consent needed. The adaptation of a week
// (task 4.5) comes with its plan, and only with the health-data consent.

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
  /** Adaptations that eased (part of) this week, of the active plans. */
  readonly adaptations: PlanAdaptation[];
}

const DAY_MS = 86_400_000;
/** Whether the plan week starting `weekStart` overlaps the 7 days from `from`. */
const overlaps = (weekStart: string, from: string) => Math.abs(Date.parse(weekStart) - Date.parse(from)) < 7 * DAY_MS;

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
    const active = plans.data.items.filter((plan) => plan.status === 'active');
    const details = await Promise.all(
      active.map((plan) =>
        callApi(
          context.session,
          userId,
          'GET /v1/plans/{id}',
          (o) => getPlan(plan.id, o),
          200,
          (res) => res.data as TrainingPlanDetail,
        ),
      ),
    );
    const adaptations: PlanAdaptation[] = [];
    for (const detail of details) {
      if (!detail.ok) return detail;
      const { adaptation } = detail.data;
      if (adaptation?.status === 'applied' && overlaps(adaptation.weekStart, from)) adaptations.push(adaptation);
    }
    const week: PlanWeek = { hasPlan: active.length > 0, sessions: sessions.data.items, adaptations };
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
