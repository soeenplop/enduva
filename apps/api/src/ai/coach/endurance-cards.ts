// The cards of the plan and activity tools (#86 phase 3, ADR-0011): a training plan, the sessions a change touched and
// an activity, as the change left them. Notes are never in a card.
import type { CoachPlanSession, PlannedSession, TrainingPlan } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { speedMps } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { readPlans, readSessions } from '../../plans/read.js';
import type { CardAction } from './cards.js';
import { addDays } from './results.js';
import { type CardBody, ToolInputError } from './tool.js';

/** Training sessions a plan's card lists by day; a longer plan is summarised by week. */
const PLAN_CARD_SESSIONS = 14;
const DAY_MS = 86_400_000;

type SessionChange = 'added' | 'changed' | 'removed';

export const cardSession = (
  s: PlannedSession,
  change: SessionChange,
  movedFrom: string | null = null,
): CoachPlanSession => ({
  sessionId: s.id,
  date: s.date,
  movedFrom,
  kind: s.kind,
  sport: s.sport,
  title: s.title,
  durationS: s.targets.durationS,
  distanceM: s.targets.distanceM,
  zone: s.targets.zone,
  status: s.status,
  change,
});

/** A live plan: its sessions by day if they are few, and its weeks. */
export async function planCard(tx: Transaction, action: CardAction, planId: string): Promise<CardBody> {
  const [plan] = await readPlans(tx, sql`p.id = ${planId}`);
  if (plan === undefined) throw new ToolInputError('No such training plan');
  const training = (await readSessions(tx, sql`s.plan_id = ${planId}`)).filter((s) => s.kind !== 'rest');
  const weeks = new Map<number, { startDate: string; sessions: number; durationS: number }>();
  for (const s of training) {
    const index = Math.floor((Date.parse(s.date) - Date.parse(plan.startDate)) / DAY_MS / 7);
    const week = weeks.get(index) ?? { startDate: addDays(plan.startDate, index * 7), sessions: 0, durationS: 0 };
    week.sessions++;
    week.durationS += s.targets.durationS ?? 0;
    weeks.set(index, week);
  }
  const change = { created: 'added', updated: 'changed', deleted: 'removed' } as const;
  return {
    kind: 'plan',
    action,
    plan: {
      planId,
      name: plan.name,
      status: plan.status,
      startDate: plan.startDate,
      endDate: plan.endDate,
      sessionCount: training.length,
      weeks: [...weeks].toSorted(([a], [b]) => a - b).map(([, week]) => week),
      sessions: training.length > PLAN_CARD_SESSIONS ? [] : training.map((s) => cardSession(s, change[action])),
    },
  };
}

/** The sessions of one plan that a change touched, by day. */
export function sessionsCard(plan: TrainingPlan, sessions: readonly CoachPlanSession[]): CardBody {
  const changes = new Set(sessions.map((s) => s.change));
  return {
    kind: 'sessions',
    // All added or all removed; anything else changed the plan.
    action: changes.size > 1 || changes.has('changed') ? 'updated' : changes.has('added') ? 'created' : 'deleted',
    sessions: {
      planId: plan.id,
      planName: plan.name,
      sessions: sessions.toSorted((a, b) => a.date.localeCompare(b.date)),
    },
  };
}

/** A live activity. */
export async function activityCard(tx: Transaction, action: CardAction, activityId: string): Promise<CardBody> {
  const { rows } = await tx.execute<{
    title: string | null;
    date: string;
    sport: string;
    duration: number;
    distance: number | null;
    speed: number | null;
    rpe: number | null;
  }>(
    sql`select title, app.local_date(started_at, time_zone)::text as date, sport,
               coalesce(moving_time_s, duration_s) as duration, distance_m as distance, avg_speed_mps as speed, rpe
        from app.activities where id = ${activityId} and deleted_at is null`,
  );
  const a = rows[0];
  if (a === undefined) throw new ToolInputError('No such activity');
  return {
    kind: 'activity',
    action,
    activity: {
      activityId,
      title: a.title,
      date: a.date,
      sport: a.sport,
      durationS: a.duration,
      distanceM: a.distance,
      speedMps: a.speed ?? (a.distance === null ? null : speedMps(a.distance, a.duration)),
      rpe: a.rpe,
    },
  };
}
