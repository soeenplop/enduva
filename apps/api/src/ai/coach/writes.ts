// The write helpers of the coach's tools (#86): a row of the user locked after the sync lock, replaced, created or
// deleted like the REST endpoints do it (the entity's payload check, the sync versioning), with mistakes of the model
// as input errors. The health-data consent needs no check: the turn's egress gate holds it (locked) until the turn ends.
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { ProblemException } from '../../problem/problem.js';
import { create, write } from '../../strength/synced-resource.js';
import { type SyncEntity, type SyncRow, tableOf } from '../../sync/entity.js';
import { openState, planRow, planState } from './plan-changes.js';
import { type ChangedRow, type ToolContext, ToolInputError } from './tool.js';

const label = (entity: SyncEntity) => entity.name.replaceAll('_', ' ');

/** A live row of the user, locked, after the sync lock; an input error otherwise. */
export async function lockRow(ctx: ToolContext, entity: SyncEntity, rowId: string): Promise<SyncRow> {
  await ctx.tx.execute(sql`select app.sync_begin()`);
  const { rows } = await ctx.tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${tableOf(entity)} t where t.id = ${rowId} and t.deleted_at is null for update`,
  );
  if (rows[0] === undefined) throw new ToolInputError(`No such ${label(entity)}`);
  return rows[0].row;
}

function parse(entity: SyncEntity, data: unknown): Record<string, unknown> {
  const parsed = entity.payload.safeParse(data);
  if (!parsed.success) throw new ToolInputError(`Invalid ${label(entity)}: ${parsed.error.issues[0]?.message ?? ''}`);
  return parsed.data;
}

/** Replaces a live row's payload. */
export async function replaceRow(ctx: ToolContext, entity: SyncEntity, rowId: string, data: unknown): Promise<SyncRow> {
  const values = parse(entity, data);
  const set = Object.entries(entity.columns).map(
    ([field, column]) => sql`${sql.identifier(column)} = ${values[field] ?? null}`,
  );
  return (await write(
    ctx.tx,
    sql`update ${tableOf(entity)} t set ${sql.join(set, sql`, `)} where t.id = ${rowId} returning to_jsonb(t) as row`,
  ))!;
}

/** Creates a row. */
export async function createRow(ctx: ToolContext, entity: SyncEntity, data: unknown): Promise<SyncRow> {
  parse(entity, data);
  return create(ctx.tx, entity, data);
}

/** Tombstones a live row. */
export async function deleteRow(ctx: ToolContext, entity: SyncEntity, rowId: string): Promise<SyncRow> {
  return (await write(
    ctx.tx,
    sql`update ${tableOf(entity)} t set deleted_at = now() where t.id = ${rowId} returning to_jsonb(t) as row`,
  ))!;
}

/** The plan session a workout or activity completes, as stored. */
async function completedSession(tx: Transaction, entity: 'workout' | 'activity', id: string) {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select id from app.planned_sessions
        where ${sql.identifier(entity === 'workout' ? 'completed_workout_id' : 'completed_activity_id')} = ${id}`,
  );
  return rows[0]?.id ?? null;
}

/**
 * Runs the effects of a written workout or activity (`after`) and adds the plan sessions whose completion they changed
 * to the change, so the undo puts exactly those back and refuses if the user edited one since.
 */
export async function settle(
  ctx: ToolContext,
  entity: 'workout' | 'activity',
  rows: readonly ChangedRow[],
  after: () => Promise<void>,
): Promise<readonly ChangedRow[]> {
  const own = rows.find((r) => r.entity === entity)!;
  const left = await completedSession(ctx.tx, entity, own.id);
  const before = left === null ? undefined : await planState(ctx.tx, 'planned_session', left);
  await after();
  const taken = await completedSession(ctx.tx, entity, own.id);
  const sessions: (ChangedRow | undefined)[] = [];
  if (left !== null && left !== taken)
    sessions.push(planRow('planned_session', left, before, await planState(ctx.tx, 'planned_session', left)));
  if (taken !== null && taken !== left) {
    const state = await planState(ctx.tx, 'planned_session', taken);
    sessions.push(planRow('planned_session', taken, openState(state!), state));
  }
  return [
    ...rows.map((r) => (r === own && r.before === null ? { ...r, completes: taken } : r)),
    ...sessions.filter((s) => s !== undefined),
  ];
}

/** Refuses the undo of a created workout or activity that completes another session than the change left it with. */
export async function checkCompletes(tx: Transaction, row: ChangedRow): Promise<void> {
  if (row.completes === undefined || (row.entity !== 'workout' && row.entity !== 'activity')) return;
  if ((await completedSession(tx, row.entity, row.id)) !== row.completes)
    throw new ProblemException('coach_change_conflict');
}
