// The write helpers of the coach's tools (#86): a row of the user locked after the sync lock, replaced, created or
// deleted like the REST endpoints do it (the entity's payload check, the sync versioning), with mistakes of the model
// as input errors. The health-data consent needs no check: the turn's egress gate holds it (locked) until the turn ends.
import { sql } from 'drizzle-orm';

import { create, write } from '../../strength/synced-resource.js';
import { type SyncEntity, type SyncRow, tableOf } from '../../sync/entity.js';
import { type ToolContext, ToolInputError } from './tool.js';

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
