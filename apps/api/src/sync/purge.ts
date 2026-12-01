import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { type SyncEntity, type SyncRegistry, tableOf } from './entity.js';

/**
 * Storage objects of purged tombstones (ADR-0003 → Delete). `collect` runs in the purge transaction before the rows are
 * deleted and returns the exact keys of their objects; `remove` runs only after that transaction committed, so a
 * tombstone whose objects may be gone can never be restored. Exact keys, never a folder listing: a later row with the
 * same id has objects of its own that must stay. If `remove` throws, the failure is reported like a failed purge, and
 * the objects, which no row names any more, are left to the stream sweep.
 */
export interface PurgeObjects {
  readonly collect: (tx: Transaction, entity: SyncEntity, ids: readonly string[]) => Promise<readonly string[]>;
  readonly remove: (keys: readonly string[]) => Promise<void>;
}

/** Several object hooks as one: each removes the keys it collected. */
export function allObjects(...hooks: readonly PurgeObjects[]): PurgeObjects {
  const SEPARATOR = '\u0000';
  return {
    async collect(tx, entity, ids) {
      const keys: string[] = [];
      for (const [i, hook] of hooks.entries())
        for (const key of await hook.collect(tx, entity, ids)) keys.push(`${i}${SEPARATOR}${key}`);
      return keys;
    },
    async remove(keys) {
      for (const [i, hook] of hooks.entries()) {
        const own = keys.filter((key) => key.startsWith(`${i}${SEPARATOR}`)).map((key) => key.slice(`${i}`.length + 1));
        if (own.length > 0) await hook.remove(own);
      }
    },
  };
}

// Tombstone retention (ADR-0004 → Tombstones): the worker removes tombstones and delivery-log rows older than
// app.sync_retention_cutoff() (90 days) and raises the user's purge mark, which expires pull cursors below it.

export interface PurgeCounts {
  readonly users: number;
  readonly tombstones: number;
  readonly mutations: number;
  /** Users whose purge failed; they are retried on the next run. */
  readonly failed: number;
}

export interface PurgeOptions {
  readonly objects?: PurgeObjects;
  /** A user's purge failed; the others go on. Without it, the first failure is thrown after the others ran. */
  readonly onError?: (error: unknown) => void;
}

/** Purges every user with expired rows, one worker transaction per user. A failing user doesn't stop the others. */
export async function purgeSync(
  db: Database,
  registry: SyncRegistry,
  options: PurgeOptions = {},
): Promise<PurgeCounts> {
  // Acting for no user, the `worker_purge_scan` policies show exactly the expired rows.
  const users = await withWorkerScanTx(db, async (tx) => {
    const parts = [
      sql`select user_id from app.sync_mutations`,
      ...registry.all().map((entity) => sql`select user_id from ${tableOf(entity)}`),
    ];
    const { rows } = await tx.execute<{ user_id: string }>(
      sql`select distinct user_id from (${sql.join(parts, sql` union all `)}) expired`,
    );
    return rows.map((row) => row.user_id);
  });

  let tombstones = 0;
  let mutations = 0;
  const errors: unknown[] = [];
  for (const userId of users) {
    try {
      const counts = await purgeUser(db, registry, userId, options.objects);
      tombstones += counts.tombstones;
      mutations += counts.mutations;
    } catch (error) {
      errors.push(error);
      options.onError?.(error);
    }
  }
  if (options.onError === undefined && errors.length > 0) throw errors[0];
  return { users: users.length, tombstones, mutations, failed: errors.length };
}

/**
 * Purges one user in one transaction that takes the feed lock first, like every writer, and holds it while it selects
 * the expired tombstones and deletes exactly those rows. A restore takes the same lock, so it comes either before the
 * purge (the row is live and stays) or after it (`gone`). Their objects are removed only once that has committed
 * (`PurgeObjects`).
 */
export async function purgeUser(
  db: Database,
  registry: SyncRegistry,
  userId: string,
  objects?: PurgeObjects,
): Promise<Omit<PurgeCounts, 'users' | 'failed'>> {
  const keys: string[] = [];
  const counts = await withWorkerTx(db, userId, async (tx) => {
    await tx.execute(sql`select 1 from app.sync_state for update`);
    let tombstones = 0;
    let highest = 0;
    for (const entity of registry.all()) {
      const { rows: expired } = await tx.execute<{ id: string }>(
        sql`select id from ${tableOf(entity)} where deleted_at < app.sync_retention_cutoff()`,
      );
      if (expired.length === 0) continue;
      const ids = expired.map((row) => row.id);
      if (objects !== undefined) keys.push(...(await objects.collect(tx, entity, ids)));
      const { rows } = await tx.execute<{ change_seq: string }>(
        sql`delete from ${tableOf(entity)} where id = any(${`{${ids.join(',')}}`}::uuid[]) returning change_seq`,
      );
      tombstones += rows.length;
      for (const row of rows) highest = Math.max(highest, Number(row.change_seq));
    }
    if (highest > 0) await tx.execute(sql`update app.sync_state set purged_seq = greatest(purged_seq, ${highest})`);
    const removed = await tx.execute(
      sql`delete from app.sync_mutations where applied_at < app.sync_retention_cutoff()`,
    );
    return { tombstones, mutations: removed.rowCount ?? 0 };
  });
  if (objects !== undefined && keys.length > 0) await objects.remove(keys);
  return counts;
}
