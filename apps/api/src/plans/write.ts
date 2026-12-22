import {
  isValidPlanRange,
  PLAN_MAX_SESSIONS,
  type PlanCreate,
  type PlannedSession,
  PlannedSessionData,
  type PlannedSessionUpdate,
  type PlanUpdate,
  type TrainingPlan,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { ProblemException } from '../problem/problem.js';
import { type CompletionRef, REOPEN, reopenOrphanedSessions, unlinkCompletion } from './completion.js';
import { insertSessions, readPlans, readSession } from './read.js';

// The writes of plans and planned sessions, shared by the endpoints (task 4.1) and the coach's tools (#86).

const PLAN_FIELDS = {
  name: 'name',
  goal: 'goal',
  focus: 'focus',
  status: 'status',
  startDate: 'start_date',
  endDate: 'end_date',
} as const satisfies Record<keyof PlanUpdate, string>;

/** The user's plan, locked for the transaction; `not_found` without one. */
export async function lockPlan(tx: Transaction, id: string): Promise<TrainingPlan> {
  await tx.execute(sql`select 1 from app.training_plans where id = ${id} for update`);
  const [plan] = await readPlans(tx, sql`p.id = ${id}`);
  if (plan === undefined) throw new ProblemException('not_found');
  return plan;
}

/**
 * Inserts a plan with its sessions and returns its id. `ai`: the prompt and model that wrote it; with `draft`, the plan
 * generation's draft (#695) for the user to accept or discard; otherwise it is `active` (the coach's plans).
 */
export async function insertPlan(
  tx: Transaction,
  plan: PlanCreate,
  ai?: { readonly prompt: string; readonly modelId: string; readonly draft?: boolean },
): Promise<string> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into app.training_plans (user_id, name, goal, focus, source, status, start_date, end_date, ai_prompt,
                                        ai_model)
        values (app.current_user_id(), ${plan.name}, ${plan.goal}, ${plan.focus}, ${ai === undefined ? 'manual' : 'ai'},
                ${ai?.draft === true ? 'draft' : 'active'}, ${plan.startDate}, ${plan.endDate}, ${ai?.prompt ?? null},
                ${ai?.modelId.slice(0, 200) ?? null})
        returning id`,
  );
  const id = rows[0]!.id;
  await insertSessions(tx, id, plan.sessions);
  return id;
}

/** How long a draft waits to be accepted; an older one is stale: not served, and removed by the next generation. */
export const DRAFT_DAYS = 7;

/** Deletes all of the user's drafts: a new generation replaces the earlier one, stale or not. */
export async function deleteDrafts(tx: Transaction): Promise<void> {
  // The feed lock first, like `deletePlan`.
  await tx.execute(sql`select app.sync_begin()`);
  await tx.execute(sql`delete from app.training_plans where user_id = app.current_user_id() and status = 'draft'`);
}

/** Turns the user's draft into an `active` plan. A plan that isn't a draft (any more) stays as it is. */
export async function acceptDraft(tx: Transaction, id: string): Promise<void> {
  await tx.execute(
    sql`update app.training_plans set status = 'active'
        where id = ${id} and user_id = app.current_user_id() and status = 'draft'`,
  );
}

/** Changes the fields given. */
export async function updatePlan(tx: Transaction, id: string, changes: PlanUpdate): Promise<TrainingPlan> {
  const current = await lockPlan(tx, id);
  const range = { startDate: changes.startDate ?? current.startDate, endDate: changes.endDate ?? current.endDate };
  if (!isValidPlanRange(range)) throw new ProblemException('bad_request');
  const sets = Object.entries(changes).map(
    ([field, value]) => sql`${sql.identifier(PLAN_FIELDS[field as keyof PlanUpdate])} = ${value ?? null}`,
  );
  if (sets.length > 0) await tx.execute(sql`update app.training_plans set ${sql.join(sets, sql`, `)} where id = ${id}`);
  return (await readPlans(tx, sql`p.id = ${id}`))[0]!;
}

/** Deletes the plan with its sessions. */
export async function deletePlan(tx: Transaction, id: string): Promise<void> {
  // Deleting the plan locks all its sessions: the feed lock first, as matching in a sync batch holds sessions too.
  await tx.execute(sql`select app.sync_begin()`);
  const { rowCount } = await tx.execute(
    sql`delete from app.training_plans where id = ${id} and user_id = app.current_user_id()`,
  );
  if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
}

/** Adds sessions to the user's plan; returns their ids. Locks the plan, so concurrent adds count each other. */
export async function addSessions(
  tx: Transaction,
  planId: string,
  sessions: readonly PlannedSessionData[],
): Promise<string[]> {
  await lockPlan(tx, planId);
  const { rows } = await tx.execute<{ count: number }>(
    sql`select count(*)::int as count from app.planned_sessions where plan_id = ${planId}`,
  );
  if (rows[0]!.count + sessions.length > PLAN_MAX_SESSIONS) throw new ProblemException('planned_session_limit');
  return insertSessions(tx, planId, sessions);
}

export const isLinked = (s: PlannedSession) => s.completedActivityId !== null || s.completedWorkoutId !== null;

/** The user's session, locked for the transaction with `lock`; `not_found` without one. */
export async function sessionOf(tx: Transaction, id: string, lock = false): Promise<PlannedSession> {
  if (lock) await tx.execute(sql`select 1 from app.planned_sessions where id = ${id} for update`);
  const session = await readSession(tx, id);
  if (session === undefined) throw new ProblemException('not_found');
  return session;
}

/**
 * Changes the fields given. A new day for an open session makes it `moved`, keeping the first planned day in
 * `original_date`; back on that day it is `planned` again. While a link exists, day, kind, sport and status stay. A new
 * `kind` (the coach's only) drops what the new one can't have: sport, routine and targets.
 */
export async function updateSession(
  tx: Transaction,
  id: string,
  u: PlannedSessionUpdate & { readonly kind?: PlannedSessionData['kind'] | undefined },
): Promise<PlannedSession> {
  await reopenOrphanedSessions(tx);
  const current = await sessionOf(tx, id, true);
  const date = u.date ?? current.date;
  const kind = u.kind ?? (current.kind as PlannedSessionData['kind']);
  const sameKind = kind === current.kind;
  const sport = u.sport ?? (sameKind ? (current.sport as PlannedSessionData['sport']) : null);
  if (
    isLinked(current) &&
    (date !== current.date || !sameKind || sport !== current.sport || (u.status ?? 'done') !== 'done')
  )
    throw new ProblemException('planned_session_completed');
  const targets = sameKind ? current.targets : kind === 'rest' ? {} : { ...current.targets, workout: null };
  // Targets the update leaves alone are stored as they are, unchecked: a row written outside the API may hold some that
  // no longer parse, and a title change shouldn't fail on them (#605). The checks against the kind can't change then.
  const keepTargets = u.targets === undefined && sameKind;
  // The merged session follows the rules of a new one (kind, sport, routine, targets).
  const merged = PlannedSessionData.safeParse({
    date,
    sortOrder: u.sortOrder ?? current.sortOrder,
    title: u.title === undefined ? current.title : u.title,
    notes: u.notes === undefined ? current.notes : u.notes,
    targets: keepTargets ? undefined : (u.targets ?? targets),
    routineId: u.routineId === undefined ? (sameKind ? current.routineId : null) : u.routineId,
    kind,
    sport,
  });
  if (!merged.success) throw new ProblemException('bad_request');

  let originalDate = current.originalDate;
  if (date !== current.date) {
    originalDate ??= current.date;
    if (date === originalDate) originalDate = null;
  }
  const requested = u.status ?? current.status;
  const open = requested === 'planned' || requested === 'moved';
  const status = open ? (originalDate === null ? 'planned' : 'moved') : requested;

  const s = merged.data;
  // Kept targets aren't written: the session read serves a readable projection of what may be stored (#605).
  const targetsSet = keepTargets ? sql`targets` : sql`${JSON.stringify(s.targets)}::jsonb`;
  await tx.execute(
    sql`update app.planned_sessions
        set date = ${s.date}, original_date = ${originalDate}, sort_order = ${s.sortOrder}, title = ${s.title},
            notes = ${s.notes}, targets = ${targetsSet}, kind = ${s.kind}, sport = ${s.sport},
            routine_id = ${s.routineId}, status = ${status}
        where id = ${id}`,
  );
  return sessionOf(tx, id);
}

export async function deleteSession(tx: Transaction, id: string): Promise<void> {
  const { rowCount } = await tx.execute(
    sql`delete from app.planned_sessions s using app.training_plans p
        where s.id = ${id} and s.user_id = app.current_user_id() and p.id = s.plan_id and p.status <> 'draft'`,
  );
  if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
}

/**
 * Links the activity (endurance session) or workout (strength session) that completed the session, whatever its
 * sport or day: the user's choice wins over matching. The activity's or workout's link to another session moves here.
 */
export async function linkSession(tx: Transaction, id: string, ref: CompletionRef): Promise<PlannedSession> {
  // The user's feed lock first, as sync push, the stream upload and the worker take it before any row (#583): a
  // batched push holds the sessions it matched while it writes the next activity, so locking that activity here
  // first could deadlock. It also serializes manual links that move completions between the same sessions.
  await reopenOrphanedSessions(tx);
  const table = sql.raw(ref.kind === 'activity' ? 'app.activities' : 'app.workouts');
  const { rows } = await tx.execute(sql`select 1 from ${table} where id = ${ref.id} and deleted_at is null for update`);
  const session = await sessionOf(tx, id, true);
  if (rows.length === 0) throw new ProblemException('not_found');
  if (session.kind !== (ref.kind === 'activity' ? 'endurance' : 'strength')) throw new ProblemException('bad_request');
  if ((ref.kind === 'activity' ? session.completedActivityId : session.completedWorkoutId) === ref.id) {
    // Confirming an automatic link makes it the user's, so a later edit of the activity no longer moves it.
    if (session.completionSource !== 'manual')
      await tx.execute(sql`update app.planned_sessions set completion_source = 'manual' where id = ${id}`);
    return sessionOf(tx, id);
  }
  await unlinkCompletion(tx, ref);
  await tx.execute(
    sql`update app.planned_sessions
        set status = 'done', completed_activity_id = ${ref.kind === 'activity' ? ref.id : null},
            completed_workout_id = ${ref.kind === 'workout' ? ref.id : null}, completion_source = 'manual'
        where id = ${id}`,
  );
  return sessionOf(tx, id);
}

/** Removes the session's link; the session reopens. Matching won't link the same activity or workout again. */
export async function unlinkSession(tx: Transaction, id: string): Promise<PlannedSession> {
  await reopenOrphanedSessions(tx);
  const session = await sessionOf(tx, id, true);
  if (!isLinked(session)) return session;
  await tx.execute(sql`update app.planned_sessions set ${REOPEN} where id = ${id}`);
  return sessionOf(tx, id);
}
