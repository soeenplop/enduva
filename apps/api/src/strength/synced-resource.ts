import { randomUUID } from 'node:crypto';

import { DatabaseError, type Transaction } from '@enduva/db';
import { DrizzleQueryError, type SQL, sql } from 'drizzle-orm';
import type { Response } from 'express';

import { ProblemException } from '../problem/problem.js';
import { type SyncEntity, type SyncRow, tableOf, toRecord } from '../sync/entity.js';

// REST create, replace, read and delete of a synced entity (task 2.2) with the sync push's semantics (ADR-0004): the
// database stamps version and change_seq, a write replaces the whole payload, a delete leaves a tombstone. A
// client's version is the entity tag: `"<version>"`.

/** The API shape of a row: `id`, `version` and the payload fields. */
export function resource<T>(entity: SyncEntity, row: SyncRow): T {
  return { id: row.id, version: row.version, ...toRecord(entity, row).data } as T;
}

const etag = (row: SyncRow) => `"${row.version}"`;

/**
 * The parsed body, after the entity's admission check (e.g. the health-data consent: `403 consent_required`). The
 * user's sync lock comes first, the order every synced writer takes (ADR-0006), so a consent the check holds stays
 * locked through the write.
 */
async function payload(tx: Transaction, entity: SyncEntity, body: unknown): Promise<Record<string, unknown>> {
  const parsed = entity.payload.safeParse(body);
  if (!parsed.success) throw new ProblemException('bad_request');
  await tx.execute(sql`select app.sync_begin()`);
  const refused = await entity.admit?.(tx, 'upsert');
  if (refused !== undefined) throw new ProblemException(refused);
  return parsed.data;
}

/**
 * Checks a write fails on a client's mistake, `400 bad_request`: a change to a field fixed at create, or a link to a
 * row of another account. Any other check is an internal error (500).
 */
const BAD_REQUEST_CHECKS: ReadonlySet<string> = new Set([
  'body_metrics_provenance_check',
  'diary_entries_dish_owner_check',
  'dishes_recipe_owner_check',
]);

/**
 * Takes the sync sequence first, like every synced writer, then runs the write. A unique key other than the id (one
 * favourite per food) is `409 already_exists`, a change to a field fixed at create (a body metric's source) or a link
 * to another account's row `400 bad_request`.
 */
export async function write(tx: Transaction, query: ReturnType<typeof sql>): Promise<SyncRow | undefined> {
  await tx.execute(sql`select app.sync_begin()`);
  try {
    const { rows } = await tx.execute<{ row: SyncRow }>(query);
    return rows[0]?.row;
  } catch (error) {
    const cause = error instanceof DrizzleQueryError ? error.cause : error;
    if (cause instanceof DatabaseError && cause.code === '23505' && cause.constraint?.endsWith('_pkey') !== true)
      throw new ProblemException('already_exists');
    if (cause instanceof DatabaseError && cause.code === '23514' && BAD_REQUEST_CHECKS.has(cause.constraint ?? ''))
      throw new ProblemException('bad_request');
    throw error;
  }
}

/** The live rows, in `order` (over the alias `t`). */
export async function listLive(tx: Transaction, entity: SyncEntity, order: SQL): Promise<SyncRow[]> {
  const { rows } = await tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${tableOf(entity)} t where t.deleted_at is null order by ${order}, t.id`,
  );
  return rows.map((r) => r.row);
}

export async function readLive(tx: Transaction, entity: SyncEntity, id: string, res: Response): Promise<SyncRow> {
  const { rows } = await tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${tableOf(entity)} t where t.id = ${id} and t.deleted_at is null`,
  );
  const row = rows[0]?.row;
  if (row === undefined) throw new ProblemException('not_found');
  res.setHeader('ETag', etag(row));
  return row;
}

/** Inserts a new row with a server-made id; `res` gets its ETag. */
export async function create(tx: Transaction, entity: SyncEntity, body: unknown, res?: Response): Promise<SyncRow> {
  const values = await payload(tx, entity, body);
  const columns = Object.entries(entity.columns);
  const row = await write(
    tx,
    sql`insert into ${tableOf(entity)} as t
          (id, user_id, ${sql.join(
            columns.map(([, column]) => sql.identifier(column)),
            sql`, `,
          )})
        values (${randomUUID()}, app.current_user_id(), ${sql.join(
          columns.map(([field]) => sql`${values[field] ?? null}`),
          sql`, `,
        )})
        returning to_jsonb(t) as row`,
  );
  res?.setHeader('ETag', etag(row!));
  return row!;
}

/** The version `If-Match` names: missing `428`, anything but `"<n>"` `412`. */
function expectedVersion(ifMatch: string | undefined): number {
  if (ifMatch === undefined) throw new ProblemException('precondition_required');
  const match = /^"([1-9][0-9]{0,15})"$/.exec(ifMatch.trim());
  if (match === null) throw new ProblemException('precondition_failed');
  return Number(match[1]);
}

/** Replaces a live row whose version `If-Match` names (`412` otherwise, `404` without a live row). */
export async function replace(
  tx: Transaction,
  entity: SyncEntity,
  id: string,
  body: unknown,
  ifMatch: string | undefined,
  res: Response,
): Promise<SyncRow> {
  const values = await payload(tx, entity, body);
  const version = expectedVersion(ifMatch);
  const set = Object.entries(entity.columns).map(
    ([field, column]) => sql`${sql.identifier(column)} = ${values[field] ?? null}`,
  );
  const row = await guarded(tx, entity, id, version, sql.join(set, sql`, `));
  res.setHeader('ETag', etag(row));
  return row;
}

/** Tombstones a live row whose version `If-Match` names. */
export async function remove(
  tx: Transaction,
  entity: SyncEntity,
  id: string,
  ifMatch: string | undefined,
): Promise<void> {
  await guarded(tx, entity, id, expectedVersion(ifMatch), sql`deleted_at = now()`);
}

async function guarded(
  tx: Transaction,
  entity: SyncEntity,
  id: string,
  version: number,
  set: ReturnType<typeof sql>,
): Promise<SyncRow> {
  const row = await write(
    tx,
    sql`update ${tableOf(entity)} as t set ${set}
        where t.id = ${id} and t.deleted_at is null and t.version = ${version} returning to_jsonb(t) as row`,
  );
  if (row !== undefined) return row;
  const { rows } = await tx.execute(
    sql`select 1 from ${tableOf(entity)} t where t.id = ${id} and t.deleted_at is null`,
  );
  throw new ProblemException(rows.length === 0 ? 'not_found' : 'precondition_failed');
}
