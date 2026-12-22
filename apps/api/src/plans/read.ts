import { type PlannedSession, type PlannedSessionData, SessionTargetsView, type TrainingPlan } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

// Reads and the session insert shared by the plan and session endpoints (task 4.1).

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

const planColumns = sql`p.id, p.name, p.goal, p.focus, p.status, p.source, p.start_date::text as "startDate",
  p.end_date::text as "endDate", p.ai_prompt as "aiPrompt", p.ai_model as "aiModel",
  ${iso('p.created_at')} as "createdAt", ${iso('p.updated_at')} as "updatedAt"`;

/**
 * A session's columns over `s` and `o` (`orphanOf`). A session whose completing activity or workout is deleted or gone
 * (an unlink that failed, ADR-0009 → Isolation) reads as reopened; the next session edit stores that.
 */
const sessionColumns = sql`s.id, s.plan_id as "planId", s.date::text as date, s.original_date::text as "originalDate",
  s.sort_order as "sortOrder", s.kind, s.sport, s.title, s.notes, s.targets, s.routine_id as "routineId",
  case when o.orphan then case when s.original_date is null then 'planned' else 'moved' end else s.status end as status,
  case when o.orphan then null else s.completed_activity_id end as "completedActivityId",
  case when o.orphan then null else s.completed_workout_id end as "completedWorkoutId",
  case when o.orphan then null else s.completion_source end as "completionSource",
  ${iso('s.created_at')} as "createdAt", ${iso('s.updated_at')} as "updatedAt"`;

export const orphanOf = sql`cross join lateral (select
  s.completed_activity_id is not null and not exists (
    select 1 from app.activities a where a.id = s.completed_activity_id and a.deleted_at is null)
  or s.completed_workout_id is not null and not exists (
    select 1 from app.workouts w where w.id = s.completed_workout_id and w.deleted_at is null) as orphan) o`;

/**
 * Drafts (#695) are generated plans the user hasn't accepted: only the draft endpoints read them (`drafts`), every
 * other read of plans and sessions leaves them out, and with it every edit that reads first (`lockPlan`, `sessionOf`).
 */
const visible = (drafts: boolean) => (drafts ? sql`p.status = 'draft'` : sql`p.status <> 'draft'`);

/** The user's plans matching `where` (over `p`), newest start first; with `drafts`, only drafts. */
export async function readPlans(tx: Transaction, where: SQL = sql`true`, drafts = false): Promise<TrainingPlan[]> {
  const { rows } = await tx.execute<TrainingPlan>(
    sql`select ${planColumns} from app.training_plans p
        where p.user_id = app.current_user_id() and ${visible(drafts)} and ${where}
        order by p.start_date desc, p.created_at desc, p.id`,
  );
  return rows;
}

/** The user's sessions matching `where` (over `s` and its plan `p`), by day, then order; with `drafts`, only drafts'. */
export async function readSessions(tx: Transaction, where: SQL, drafts = false): Promise<PlannedSession[]> {
  const { rows } = await tx.execute<PlannedSession>(
    sql`select ${sessionColumns} from app.planned_sessions s join app.training_plans p on p.id = s.plan_id ${orphanOf}
        where s.user_id = app.current_user_id() and ${visible(drafts)} and ${where}
        order by s.date, s.sort_order, s.created_at, s.id`,
  );
  return rows.map((s) => ({ ...s, targets: readableTargets(s.targets) }));
}

/**
 * Stored targets as the contract serves them. A row written outside the API may hold some that no longer parse (#605):
 * those fields read as null, the stored JSON stays as it is.
 */
function readableTargets(stored: unknown): PlannedSession['targets'] {
  if (SessionTargetsView.safeParse(stored).success) return stored as PlannedSession['targets'];
  const fields = typeof stored === 'object' && stored !== null ? (stored as Record<string, unknown>) : {};
  const shape = SessionTargetsView.shape;
  return Object.fromEntries(
    Object.entries(shape).map(([key, schema]) => {
      const field = schema.safeParse(fields[key]);
      return [key, field.success ? field.data : null];
    }),
  ) as PlannedSession['targets'];
}

/** One session of the user, or undefined. */
export async function readSession(tx: Transaction, id: string): Promise<PlannedSession | undefined> {
  return (await readSessions(tx, sql`s.id = ${id}`))[0];
}

/** Inserts sessions into a plan of the user and returns their ids. */
export async function insertSessions(
  tx: Transaction,
  planId: string,
  sessions: readonly PlannedSessionData[],
): Promise<string[]> {
  if (sessions.length === 0) return [];
  const values = sessions.map(
    (s) =>
      sql`(app.current_user_id(), ${planId}::uuid, ${s.date}::date, ${s.sortOrder}::smallint, ${s.kind}, ${s.sport},
           ${s.title}, ${s.notes}, ${JSON.stringify(s.targets)}::jsonb, ${s.routineId}::uuid)`,
  );
  const { rows } = await tx.execute<{ id: string }>(
    sql`insert into app.planned_sessions (user_id, plan_id, date, sort_order, kind, sport, title, notes, targets,
                                          routine_id)
        values ${sql.join(values, sql`, `)} returning id`,
  );
  return rows.map((r) => r.id);
}
