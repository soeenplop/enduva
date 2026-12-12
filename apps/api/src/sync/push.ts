import type { SyncMutation, SyncMutationResult, SyncRecord, SyncStatus } from '@enduva/contracts';
import { DatabaseError, type syncRejectReasons, type Transaction } from '@enduva/db';
import { DrizzleQueryError, sql } from 'drizzle-orm';

import { hasActiveConsent } from '../consent/consent.js';
import { type SyncEntity, type SyncRegistry, type SyncRow, tableOf, toRecord, visible } from './entity.js';

// Push (ADR-0004 → Push): mutations applied in order in the request transaction, each in a savepoint, and logged in
// app.sync_mutations so a mutation id takes effect at most once.

/** The server's reject codes; the delivery log accepts nothing else (ADR-0004 → Duplicates). */
export type RejectReason = (typeof syncRejectReasons)[number];

interface Outcome {
  readonly status: SyncStatus;
  readonly row?: SyncRow;
  readonly reason?: RejectReason;
}

/** The mutation id is in the log already: roll back what this delivery did and answer the stored result. */
class Duplicate extends Error {}

const rejected = (reason: RejectReason): Outcome => ({ status: 'rejected', reason });

export async function push(
  tx: Transaction,
  registry: SyncRegistry,
  mutations: readonly SyncMutation[],
): Promise<SyncMutationResult[]> {
  // Lock the user's feed before any consent, entity, derived-load or recompute queue row (ADR-0006).
  await tx.execute(sql`select app.sync_begin()`);
  // Without consent, results echo no live health-data row (a conflict or duplicate could carry one). Hold the active
  // consent row locked (`for share`) through result construction so a concurrent withdrawal waits for this push
  // instead of committing before a conflict or duplicate echoes a live row.
  const health = await hasActiveConsent(tx, 'health_data');
  const results: SyncMutationResult[] = [];
  for (const mutation of mutations) results.push(await pushOne(tx, registry, mutation, health));
  return results;
}

async function pushOne(
  tx: Transaction,
  registry: SyncRegistry,
  m: SyncMutation,
  health: boolean,
): Promise<SyncMutationResult> {
  const entity = registry.get(m.entity);
  try {
    return await tx.transaction(async (sp) => {
      const outcome = await sp
        .transaction(async (inner) => {
          const applied = await apply(inner, entity, m);
          if (applied.status === 'applied' && applied.row !== undefined) await entity?.afterApply?.(inner, applied.row);
          return applied;
        })
        .catch(rejection);
      const row = outcome.row;
      const version = row?.version ?? null;
      const record =
        entity !== undefined && row !== undefined && visible(entity, row, health) ? toRecord(entity, row) : undefined;
      // A parallel delivery of the same id waits here for the other transaction and then finds its row. Only a
      // registered entity's key is logged, never the name a client sent.
      const logged = await sp.execute(
        sql`insert into app.sync_mutations
              (user_id, mutation_id, entity, entity_id, op, base_version, status, result_version, reason)
            values (app.current_user_id(), ${m.mutationId}, ${entity?.name ?? null}, ${m.entityId}, ${m.op},
                    ${m.baseVersion ?? null}, ${outcome.status}, ${version}, ${outcome.reason ?? null})
            on conflict (user_id, mutation_id) do nothing`,
      );
      if (logged.rowCount === 0) throw new Duplicate();
      return result(m, outcome.status, false, version, record, outcome.reason);
    });
  } catch (error) {
    if (!(error instanceof Duplicate)) throw error;
    return duplicate(tx, registry, m, health);
  }
}

async function apply(tx: Transaction, entity: SyncEntity | undefined, m: SyncMutation): Promise<Outcome> {
  if (entity === undefined) return rejected('unknown_entity');
  let values: Record<string, unknown> = {};
  if (m.op !== 'delete') {
    const parsed = entity.payload.safeParse(m.payload);
    if (!parsed.success) return rejected('invalid_payload');
    values = parsed.data;
  }
  const refused = await entity.admit?.(tx, m.op);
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

  // An update, delete or restore is never turned into a create.
  if (current === undefined) return { status: 'gone' };
  const deleted = current.deleted_at !== null;
  // Delete wins: an update or delete of a tombstone is a conflict, whatever its base version (a queued edit can carry
  // the tombstone's version by coincidence). Only an explicit restore of the tombstone's exact version brings it back,
  // and a restore of a live row is a conflict too.
  if (deleted !== (m.op === 'restore') || current.version !== m.baseVersion)
    return { status: 'conflict', row: current };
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

/**
 * The stored result of an earlier delivery. The record is the current state of the **logged** target, not the retry's
 * (a client could reuse a mutation id for another row), and only for results that carry one (`applied`, `conflict`).
 */
async function duplicate(
  tx: Transaction,
  registry: SyncRegistry,
  m: SyncMutation,
  health: boolean,
): Promise<SyncMutationResult> {
  const { rows } = await tx.execute<{
    entity: string | null;
    entity_id: string;
    status: SyncStatus;
    result_version: string | null;
    reason: RejectReason | null;
  }>(
    sql`select entity, entity_id, status, result_version, reason from app.sync_mutations
        where mutation_id = ${m.mutationId}`,
  );
  const stored = rows[0];
  if (stored === undefined) throw new Error('A duplicate mutation has no log row');
  const entity = stored.entity === null ? undefined : registry.get(stored.entity);
  const carriesRecord = stored.status === 'applied' || stored.status === 'conflict';
  const row = entity !== undefined && carriesRecord ? await currentRow(tx, entity, stored.entity_id) : undefined;
  const version = stored.result_version === null ? null : Number(stored.result_version);
  const record = row && entity && visible(entity, row, health) ? toRecord(entity, row) : undefined;
  return result(m, stored.status, true, version, record, stored.reason ?? undefined);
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
