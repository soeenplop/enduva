import type { Transaction } from '@enduva/db';
import { type Completion, fitsSession, type MatchableSession, matchSession, matchWindow } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { ProblemException } from '../problem/problem.js';
import { captureError } from '../error-tracking.js';
import { safeError } from '../logging/safe-error.js';

// Completion matching (task 4.1, ADR-0009): runs in the transaction that writes an activity or strength workout,
// wherever it is written (sync push, which file imports use too, the REST edit and delete, the Hevy sync), as the user
// (API) or for the user (worker). A new one completes the best open session of an active plan on its local day or one
// day before (`matchSession`); a deleted one reopens the session it completed; an edited one that no longer fits its
// automatically linked session moves to a better one. Manual links stay until the user or a delete removes them.
// Matching runs in its own savepoint and never fails the write: a session it left linked to a deleted activity or
// workout reads as reopened (`sessionColumns`) and is reopened for good by the next session edit
// (`reopenOrphanedSessions`).

/** An activity or strength workout of the transaction's user. */
export type CompletionRef = { readonly kind: 'activity' | 'workout'; readonly id: string };

const linkColumn = (kind: CompletionRef['kind']) =>
  sql.identifier(kind === 'activity' ? 'completed_activity_id' : 'completed_workout_id');

/** A session without its link: open again, `moved` if it was moved. */
export const REOPEN = sql`status = case when original_date is null then 'planned' else 'moved' end,
  completed_activity_id = null, completed_workout_id = null, completion_source = null`;

/** Reopens the session `ref` completed, if any. */
export async function unlinkCompletion(tx: Transaction, ref: CompletionRef): Promise<void> {
  await tx.execute(sql`update app.planned_sessions set ${REOPEN} where ${linkColumn(ref.kind)} = ${ref.id}`);
}

/** A number in the session's `targets`, or null: the database accepts any JSON object there. */
const numberAt = (key: string) =>
  sql`case when jsonb_typeof(s.targets -> ${key}) = 'number' then (s.targets ->> ${key})::float8 end`;

type Loaded = Completion & { readonly deleted: boolean };

async function load(tx: Transaction, ref: CompletionRef): Promise<Loaded | undefined> {
  if (ref.kind === 'activity') {
    const { rows } = await tx.execute<{
      sport: string;
      local_date: string;
      duration_s: number;
      distance_m: number | null;
      deleted: boolean;
    }>(
      sql`select sport, app.local_date(started_at, time_zone)::text as local_date, duration_s, distance_m,
                 deleted_at is not null as deleted
          from app.activities where id = ${ref.id}`,
    );
    const a = rows[0];
    return a === undefined
      ? undefined
      : {
          kind: 'activity',
          sport: a.sport,
          localDate: a.local_date,
          durationS: a.duration_s,
          distanceM: a.distance_m,
          deleted: a.deleted,
        };
  }
  const { rows } = await tx.execute<{
    local_date: string;
    duration_s: number | null;
    routine_id: string | null;
    deleted: boolean;
  }>(
    sql`select app.local_date(started_at, time_zone)::text as local_date,
               extract(epoch from ended_at - started_at)::float8 as duration_s, routine_id,
               deleted_at is not null as deleted
        from app.workouts where id = ${ref.id}`,
  );
  const w = rows[0];
  return w === undefined
    ? undefined
    : {
        kind: 'workout',
        localDate: w.local_date,
        durationS: w.duration_s,
        routineId: w.routine_id,
        deleted: w.deleted,
      };
}

/** Both activities are locked by the confirmed merge. Keep an automatic link only while it still fits. */
export async function transferCompletion(tx: Transaction, removeId: string, keepId: string) {
  const { rows } = await tx.execute<{
    date: string;
    kind: string;
    sport: string | null;
    activity: string;
    source: string;
  }>(
    sql`select date::text as date,kind,sport,completed_activity_id as activity,completion_source as source
 from app.planned_sessions where completed_activity_id in (${keepId},${removeId}) for update`,
  );
  if (rows.length > 1) throw new ProblemException('precondition_failed');
  const link = rows[0];
  if (!link || link.activity !== removeId.toLowerCase()) return;
  const kept = await load(tx, { kind: 'activity', id: keepId });
  if (!kept || kept.deleted) throw new ProblemException('precondition_failed');
  const source = link.source === 'auto' && fitsSession(kept, link) ? 'auto' : 'manual';
  await tx.execute(sql`update app.planned_sessions set completed_activity_id=${keepId},completion_source=${source}
 where completed_activity_id=${removeId}`);
}

/** Reported instead of a failed matching's own error, whose message may carry values: its fields only (`safeError`). */
export class CompletionMatchingError extends Error {
  constructor(readonly details: ReturnType<typeof safeError>) {
    super(`completion matching failed: ${JSON.stringify(details)}`);
    this.name = 'CompletionMatchingError';
  }
}

/**
 * Brings the plan in line with a just written activity or workout: `created` is true for a new one (a first version),
 * the only time an unlinked one is matched, so a session the user unlinked isn't taken again by a later edit. Runs in a
 * savepoint: a failure is reported and rolled back alone, so the write that called it still commits.
 */
export async function refreshCompletion(tx: Transaction, ref: CompletionRef, created: boolean): Promise<void> {
  try {
    await tx.transaction((sp) => reconcile(sp, ref, created));
  } catch (error) {
    captureError(new CompletionMatchingError(safeError(error)));
  }
}

/**
 * Reopens the user's sessions whose completing activity or workout is deleted or gone: the recovery for an unlink that
 * failed in `refreshCompletion`. Takes the user's feed lock first, before any session row, like every writer of
 * activities, workouts and their links (ADR-0009 → Concurrency); call it before the edit locks a session. Reads don't
 * write: they show such a session reopened.
 */
export async function reopenOrphanedSessions(tx: Transaction): Promise<void> {
  await tx.execute(sql`select app.sync_begin()`);
  await tx.execute(
    sql`update app.planned_sessions s set ${REOPEN}
        where s.user_id = app.current_user_id()
          and (s.completed_activity_id is not null and not exists (
                 select 1 from app.activities a where a.id = s.completed_activity_id and a.deleted_at is null)
            or s.completed_workout_id is not null and not exists (
                 select 1 from app.workouts w where w.id = s.completed_workout_id and w.deleted_at is null))`,
  );
}

async function reconcile(tx: Transaction, ref: CompletionRef, created: boolean): Promise<void> {
  const item = await load(tx, ref);
  if (item === undefined) return;
  const { rows: linked } = await tx.execute<{ date: string; kind: string; sport: string | null; source: string }>(
    sql`select date::text as date, kind, sport, completion_source as source from app.planned_sessions
        where ${linkColumn(ref.kind)} = ${ref.id}`,
  );
  const link = linked[0];
  if (item.deleted) {
    if (link !== undefined) await unlinkCompletion(tx, ref);
    return;
  }
  if (link !== undefined) {
    if (link.source === 'manual' || fitsSession(item, link)) return;
    await unlinkCompletion(tx, ref);
  } else if (!created) return;

  const window = matchWindow(item.localDate);
  const { rows: sessions } = await tx.execute<MatchableSession & Record<string, unknown>>(
    sql`select s.id, s.date::text as date, s.sort_order as "sortOrder", s.kind, s.sport, s.status,
               false as linked, ${numberAt('durationS')} as "targetDurationS",
               ${numberAt('distanceM')} as "targetDistanceM", s.routine_id as "routineId"
        from app.planned_sessions s join app.training_plans p on p.id = s.plan_id
        where p.status = 'active' and s.date between ${window.from}::date and ${window.to}::date
          and s.status in ('planned', 'moved') and s.completed_activity_id is null and s.completed_workout_id is null
        for update of s`,
  );
  const sessionId = matchSession(item, sessions);
  if (sessionId === undefined) return;
  await tx.execute(
    sql`update app.planned_sessions
        set status = 'done', ${linkColumn(ref.kind)} = ${ref.id}, completion_source = 'auto'
        where id = ${sessionId}`,
  );
}
