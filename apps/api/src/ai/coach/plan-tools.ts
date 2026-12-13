// The coach's training-plan tool (#629, ADR-0011): the user's plans and planned sessions. Read only; it needs no
// consent besides the chat's own. Names, the plan's goal and session titles are sent; never the sessions' notes.
import { PLAN_MAX_DAYS } from '@enduva/contracts';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { readPlans, readSessions } from '../../plans/read.js';
import { addDays, bounded, date, daysBetween, withoutNulls } from './results.js';
import { type CoachTool, defineTool } from './tool.js';

export const SESSION_RESULTS = 50;
const PLAN_RESULTS = 10;
/** Days shown by default, from today. */
const DEFAULT_DAYS = 14;

const getPlannedSessions = defineTool({
  name: 'get_planned_sessions',
  description:
    'The user’s training plans and the sessions planned for a range of days (default: the next 14), in order: kind, sport, title, targets (durationS, distanceM, heart-rate zone, interval workout; m/s, bpm, W; a target that isn’t set is left out), the routine of a strength session (routineId for get_routine), the status (planned, moved = moved to this date and still to do, done, skipped) and what completed it (completedActivityId for get_activity, completedWorkoutId for get_workout). Sessions of archived plans are left out. If truncated, ask for a shorter range.',
  input: z.object({ from: date.optional(), to: date.optional() }),
  run: async (ctx, input) => {
    const from = input.from ?? (input.to !== undefined && input.to < ctx.today ? input.to : ctx.today);
    const to = input.to ?? addDays(from, DEFAULT_DAYS - 1);
    daysBetween(from, to, PLAN_MAX_DAYS);
    const plans = bounded(
      (await readPlans(ctx.tx)).map((p) => ({
        id: p.id,
        name: p.name,
        goal: p.goal,
        focus: p.focus,
        status: p.status,
        startDate: p.startDate,
        endDate: p.endDate,
      })),
      PLAN_RESULTS,
    );
    const sessions = bounded(
      (await readSessions(ctx.tx, sql`p.status <> 'archived' and s.date between ${from}::date and ${to}::date`)).map(
        (s) => ({
          id: s.id,
          planId: s.planId,
          date: s.date,
          ...(s.originalDate === null ? {} : { originalDate: s.originalDate }),
          kind: s.kind,
          sport: s.sport,
          title: s.title,
          status: s.status,
          targets: withoutNulls(s.targets),
          routineId: s.routineId,
          completedActivityId: s.completedActivityId,
          completedWorkoutId: s.completedWorkoutId,
        }),
      ),
      SESSION_RESULTS,
    );
    return { from, to, plans: plans.items, sessions: sessions.items, truncated: plans.truncated || sessions.truncated };
  },
});

export const PLAN_TOOLS: readonly CoachTool[] = [getPlannedSessions];
