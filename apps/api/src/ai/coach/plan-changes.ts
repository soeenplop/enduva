// What the coach's changes of training plans record, and their undo (#86 phase 3, ADR-0011). Plans and planned sessions
// aren't synced: they have no version and a delete leaves no tombstone. So a change records each row itself before, and a
// fingerprint of it after. An undo needs every row to still have that fingerprint and puts the rows back with their ids.
// A restored row has its old fingerprint again, so the older changes of a row can be undone next without further steps.
import { DatabaseError, type Transaction } from '@enduva/db';
import { DrizzleQueryError, type SQL, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { REOPEN } from '../../plans/completion.js';
import { ProblemException } from '../../problem/problem.js';
import type { ChangedRow } from './tool.js';

/** `training_plan`: the plan alone; `training_plan_tree`: with its sessions, for one created or deleted as a whole. */
export const PLAN_ENTITIES = ['training_plan', 'training_plan_tree', 'planned_session'] as const;
export type PlanEntity = (typeof PLAN_ENTITIES)[number];

type Row = Record<string, unknown>;
export type PlanState = Row | undefined;

/** The fingerprint of a row that isn't there. */
const GONE = 'gone';

const fingerprint = (row: PlanState) =>
  row === undefined ? GONE : createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 16);

/** The times are the database's: a restored row is created anew. */
const json = (table: 's' | 'p') => sql`to_jsonb(${sql.raw(table)}) - 'updated_at' - 'created_at'`;

/** The user's row as it is stored, locked; undefined if there is none. The sync lock comes first. */
export async function planState(tx: Transaction, entity: PlanEntity, id: string): Promise<PlanState> {
  const query =
    entity === 'planned_session'
      ? sql`select ${json('s')} as row from app.planned_sessions s where s.id = ${id} for update`
      : sql`select ${json('p')} as row from app.training_plans p where p.id = ${id} for update`;
  const { rows } = await tx.execute<{ row: Row }>(query);
  const row = rows[0]?.row;
  if (row === undefined || entity !== 'training_plan_tree') return row;
  // The locked plan keeps sessions from being added.
  const { rows: sessions } = await tx.execute<{ row: Row }>(
    sql`select ${json('s')} as row from app.planned_sessions s where s.plan_id = ${id} order by s.id for update`,
  );
  return { ...row, sessions: sessions.map((s) => s.row) };
}

/** A session's state before matching completed it: it only takes open ones. */
export const openState = (row: Row): Row => ({
  ...row,
  status: row['original_date'] === null ? 'planned' : 'moved',
  completed_activity_id: null,
  completed_workout_id: null,
  completion_source: null,
});

/** The record of a write, from the states around it; undefined if it changed nothing. */
export function planRow(entity: PlanEntity, id: string, before: PlanState, after: PlanState): ChangedRow | undefined {
  const [from, version] = [fingerprint(before), fingerprint(after)];
  if (from === version) return undefined;
  return { entity, id, before: before === undefined ? null : { data: before, deleted: false }, from, version };
}

const isPlanRow = (row: ChangedRow): row is ChangedRow & { entity: PlanEntity } =>
  (PLAN_ENTITIES as readonly string[]).includes(row.entity);

/** The change's rows of plans and sessions, and the others. */
export function splitPlanRows(rows: readonly ChangedRow[]) {
  return { plans: rows.filter(isPlanRow), synced: rows.filter((row) => !isPlanRow(row)) };
}

/** Refuses the undo if a row isn't as the change left it. Locks them all. */
export async function checkPlanRows(tx: Transaction, rows: ReturnType<typeof splitPlanRows>['plans']): Promise<void> {
  for (const row of rows)
    if (fingerprint(await planState(tx, row.entity, row.id)) !== row.version)
      throw new ProblemException('coach_change_conflict');
}

const PLAN_COLUMNS = ['name', 'goal', 'focus', 'status', 'start_date', 'end_date'];
const PLAN_FIXED = ['id', 'user_id', 'source', 'ai_prompt', 'ai_model'];
const SESSION_COLUMNS = [
  'date',
  'original_date',
  'sort_order',
  'kind',
  'sport',
  'title',
  'notes',
  'targets',
  'routine_id',
  'status',
  'completed_activity_id',
  'completed_workout_id',
  'completion_source',
];
const SESSION_FIXED = ['id', 'user_id', 'plan_id'];

const columnList = (names: readonly string[], prefix: SQL = sql``) =>
  sql.join(
    names.map((name) => sql`${prefix}${sql.identifier(name)}`),
    sql`, `,
  );

async function insertRows(tx: Transaction, table: SQL, columns: readonly string[], rows: readonly Row[]) {
  await tx.execute(
    sql`insert into ${table} (${columnList(columns)})
        select ${columnList(columns)} from jsonb_populate_recordset(null::${table}, ${JSON.stringify(rows)}::jsonb)`,
  );
}

async function updateRow(tx: Transaction, table: SQL, columns: readonly string[], row: Row) {
  const sets = columns.map((name) => sql`${sql.identifier(name)} = r.${sql.identifier(name)}`);
  await tx.execute(
    sql`update ${table} t set ${sql.join(sets, sql`, `)}
        from jsonb_populate_record(null::${table}, ${JSON.stringify(row)}::jsonb) r where t.id = r.id`,
  );
}

const PLANS = sql`app.training_plans`;
const SESSIONS = sql`app.planned_sessions`;

async function restore(tx: Transaction, { entity, id, before, version }: ChangedRow): Promise<void> {
  const table = entity === 'planned_session' ? SESSIONS : PLANS;
  // A created plan takes its sessions with it.
  if (before === null) {
    await tx.execute(sql`delete from ${table} where id = ${id}`);
    return;
  }
  const exists = version !== GONE;
  if (entity === 'planned_session') {
    if (exists) return updateRow(tx, SESSIONS, SESSION_COLUMNS, before.data);
    return insertRows(tx, SESSIONS, [...SESSION_FIXED, ...SESSION_COLUMNS], [before.data]);
  }
  if (exists) return updateRow(tx, PLANS, PLAN_COLUMNS, before.data);
  const { sessions, ...plan } = before.data;
  await insertRows(tx, PLANS, [...PLAN_FIXED, ...PLAN_COLUMNS], [plan]);
  await insertRows(tx, SESSIONS, [...SESSION_FIXED, ...SESSION_COLUMNS], sessions as Row[]);
}

/**
 * Puts the rows back as they were before the change, after `checkPlanRows`. Refused if a session's plan is gone, or if
 * the activity or workout that had completed one is deleted or completes another by now. The change's own activities and
 * workouts are restored before.
 */
export async function restorePlanRows(tx: Transaction, rows: ReturnType<typeof splitPlanRows>['plans']): Promise<void> {
  const ids = rows.filter((row) => row.entity === 'planned_session').map((row) => row.id);
  // Links first off every session, so one that moved between two of them can go back in any order.
  if (ids.length > 0)
    await tx.execute(
      sql`update app.planned_sessions set ${REOPEN}
          where id = any(${`{${ids.join(',')}}`}::uuid[]) and completion_source is not null`,
    );
  try {
    for (const row of rows) await restore(tx, row);
  } catch (error) {
    const cause = error instanceof DrizzleQueryError ? error.cause : error;
    if (cause instanceof DatabaseError && (cause.code === '23503' || cause.code === '23505'))
      throw new ProblemException('coach_change_conflict');
    throw error;
  }
  const touched = sql`any(${`{${rows.map((row) => row.id).join(',')}}`}::uuid[])`;
  const { rows: dangling } = await tx.execute(
    sql`select from app.planned_sessions s where (s.id = ${touched} or s.plan_id = ${touched})
          and (s.completed_activity_id is not null and not exists (
                 select from app.activities a where a.id = s.completed_activity_id and a.deleted_at is null)
            or s.completed_workout_id is not null and not exists (
                 select from app.workouts w where w.id = s.completed_workout_id and w.deleted_at is null))`,
  );
  if (dangling.length > 0) throw new ProblemException('coach_change_conflict');
}
