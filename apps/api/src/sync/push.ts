import type { SyncMutation, SyncMutationResult, SyncRecord, SyncStatus } from '@enduva/contracts';
import { DatabaseError, type Transaction } from '@enduva/db';
import { DrizzleQueryError, sql } from 'drizzle-orm';

import { type SyncEntity, type SyncRegistry, type SyncRow, tableOf, toRecord } from './entity.js';

// Push (ADR-0004 → Push): mutations applied in order in the request transaction, each in a savepoint, and logged in
// app.sync_mutations so a mutation id takes effect at most once.

interface Outcome {
  readonly status: SyncStatus;
  readonly row?: SyncRow;
  readonly reason?: string;
}

/** The mutation id is in the log already: roll back what this delivery did and answer the stored result. */
class Duplicate extends Error {}

const rejected = (reason: string): Outcome => ({ status: 'rejected', reason });

export async function push(
  tx: Transaction,
  registry: SyncRegistry,
  mutations: readonly SyncMutation[],
): Promise<SyncMutationResult[]> {
  // Lock the user's feed before any entity row, as every writer does, so two pushes can't deadlock.
  await tx.execute(sql`select app.sync_begin(app.current_user_id())`);
  const results: SyncMutationResult[] = [];
  for (const mutation of mutations) results.push(await pushOne(tx, registry, mutation));
  return results;
}

async function pushOne(tx: Transaction, registry: SyncRegistry, m: SyncMutation): Promise<SyncMutationResult> {
  const entity = registry.get(m.entity);
  try {
    return await tx.transaction(async (sp) => {
      const outcome = await sp.transaction((inner) => apply(inner, entity, m)).catch(rejection);
      const record = entity !== undefined && outcome.row !== undefined ? toRecord(entity, outcome.row) : undefined;
      const version = record?.version ?? null;
      // A parallel delivery of the same id waits here for the other transaction and then finds its row.
      const logged = await sp.execute(
        sql`insert into app.sync_mutations
              (user_id, mutation_id, entity, entity_id, op, base_version, status, result_version, reason)
            values (app.current_user_id(), ${m.mutationId}, ${m.entity}, ${m.entityId}, ${m.op},
                    ${m.baseVersion ?? null}, ${outcome.status}, ${version}, ${outcome.reason ?? null})
            on conflict (user_id, mutation_id) do nothing`,
      );
      if (logged.rowCount === 0) throw new Duplicate();
      return result(m, outcome.status, false, version, record, outcome.reason);
    });
  } catch (error) {
    if (!(error instanceof Duplicate)) throw error;
    return duplicate(tx, entity, m);
  }
}

async function apply(tx: Transaction, entity: SyncEntity | undefined, m: SyncMutation): Promise<Outcome> {
  if (entity === undefined) return rejected('unknown_entity');
  let values: Record<string, unknown> = {};
  if (m.op === 'upsert') {
    const parsed = entity.payload.safeParse(m.payload);
    if (!parsed.success) return rejected('invalid_payload');
    values = parsed.data;
  }
  const refused = await entity.admit?.(tx);
  if (refused !== undefined) return rejected(refused);

  const t = tableOf(entity);
  const current = await currentRow(tx, entity, m.entityId, true);
  const columns = Object.entries(entity.columns);
  const assignments = columns.map(([field, column]) => sql`${sql.identifier(column)} = ${values[field] ?? null}`);

  if (m.baseVersion === undefined) {
    // A create never overwrites: an existing id (even a tombstone) is a conflict.
    if (current !== undefined) return { status: 'conflict', row: current };
    const names = sql.join(
      columns.map(([, column]) => sql.identifier(column)),
      sql`, `,
    );
    const params = sql.join(
      columns.map(([field]) => sql`${values[field] ?? null}`),
      sql`, `,
    );
    const row = await returning(
      tx,
      sql`insert into ${t} as t (id, user_id${columns.length > 0 ? sql`, ${names}` : sql``})
          values (${m.entityId}, app.current_user_id()${columns.length > 0 ? sql`, ${params}` : sql``})
          returning to_jsonb(t) as row`,
    );
    return { status: 'applied', row };
  }

  // An update or delete is never turned into a create.
  if (current === undefined) return { status: 'gone' };
  const deleted = current.deleted_at !== null;
  // Restoring a tombstone needs its exact version, which a client only has after pulling the delete. Any older base
  // is a delayed edit, and the delete wins.
  const restore = deleted && m.op === 'upsert';
  if ((deleted && !restore) || current.version !== m.baseVersion) return { status: 'conflict', row: current };
  const set = m.op === 'delete' ? sql`deleted_at = now()` : sql.join([...assignments, sql`deleted_at = null`], sql`, `);
  const row = await returning(
    tx,
    sql`update ${t} as t set ${set} where t.id = ${m.entityId} returning to_jsonb(t) as row`,
  );
  return { status: 'applied', row };
}

/** A failed write that is the mutation's fault becomes `rejected`; anything else fails the request. */
function rejection(error: unknown): Outcome {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (!(cause instanceof DatabaseError) || cause.code === undefined) throw error;
  // The id exists, hidden by row-level security: another account's row.
  if (cause.code === '23505' && cause.constraint?.endsWith('_pkey') === true) return rejected('id_conflict');
  if (cause.code.startsWith('23')) return rejected('constraint_violation');
  if (cause.code.startsWith('22')) return rejected('invalid_payload');
  throw error;
}

async function returning(tx: Transaction, query: ReturnType<typeof sql>): Promise<SyncRow> {
  const { rows } = await tx.execute<{ row: SyncRow }>(query);
  const row = rows[0]?.row;
  if (row === undefined) throw new Error('A sync write returned no row');
  return row;
}

export async function currentRow(
  tx: Transaction,
  entity: SyncEntity,
  id: string,
  lock = false,
): Promise<SyncRow | undefined> {
  const { rows } = await tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(t) as row from ${tableOf(entity)} t where t.id = ${id} ${lock ? sql`for update` : sql``}`,
  );
  return rows[0]?.row;
}

/** The stored result of an earlier delivery, with the entity's current state. */
async function duplicate(
  tx: Transaction,
  entity: SyncEntity | undefined,
  m: SyncMutation,
): Promise<SyncMutationResult> {
  const { rows } = await tx.execute<{ status: SyncStatus; result_version: string | null; reason: string | null }>(
    sql`select status, result_version, reason from app.sync_mutations where mutation_id = ${m.mutationId}`,
  );
  const stored = rows[0];
  if (stored === undefined) throw new Error('A duplicate mutation has no log row');
  const row = entity === undefined ? undefined : await currentRow(tx, entity, m.entityId);
  const version = stored.result_version === null ? null : Number(stored.result_version);
  return result(m, stored.status, true, version, row && entity && toRecord(entity, row), stored.reason ?? undefined);
}

function result(
  m: SyncMutation,
  status: SyncStatus,
  duplicate: boolean,
  version: number | null,
  record: SyncRecord | undefined,
  reason: string | undefined,
): SyncMutationResult {
  return { mutationId: m.mutationId, status, duplicate, version, reason: reason ?? null, ...(record && { record }) };
}
