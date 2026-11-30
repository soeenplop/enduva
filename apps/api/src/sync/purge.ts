import { type Database, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { type SyncEntity, type SyncRegistry, tableOf } from './entity.js';

/**
 * Runs before expired tombstones of `entity` are deleted, with their ids, e.g. to remove their Storage objects
 * (ADR-0003). If it throws, nothing of that user is purged and the next run retries.
 */
export type BeforePurge = (entity: SyncEntity, userId: string, ids: readonly string[]) => Promise<void>;

// Tombstone retention (ADR-0004 → Tombstones): the worker removes tombstones and delivery-log rows older than
// app.sync_retention_cutoff() (90 days) and raises the user's purge mark, which expires pull cursors below it.

export interface PurgeCounts {
  readonly users: number;
  readonly tombstones: number;
  readonly mutations: number;
}

/** Purges every user with expired rows, one worker transaction per user. */
export async function purgeSync(db: Database, registry: SyncRegistry, beforePurge?: BeforePurge): Promise<PurgeCounts> {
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
  for (const userId of users) {
    const counts = await purgeUser(db, registry, userId, beforePurge);
    tombstones += counts.tombstones;
    mutations += counts.mutations;
  }
  return { users: users.length, tombstones, mutations };
}

export async function purgeUser(
  db: Database,
  registry: SyncRegistry,
  userId: string,
  beforePurge?: BeforePurge,
): Promise<Omit<PurgeCounts, 'users'>> {
  // The ids first, so the hook sees exactly the rows deleted below: a row that expires in between waits for the next run.
  const expired = await withWorkerTx(db, userId, async (tx) => {
    const ids = new Map<SyncEntity, string[]>();
    for (const entity of registry.all()) {
      const { rows } = await tx.execute<{ id: string }>(
        sql`select id from ${tableOf(entity)} where deleted_at < app.sync_retention_cutoff()`,
      );
      if (rows.length > 0)
        ids.set(
          entity,
          rows.map((row) => row.id),
        );
    }
    return ids;
  });
  if (beforePurge !== undefined) for (const [entity, ids] of expired) await beforePurge(entity, userId, ids);

  return withWorkerTx(db, userId, async (tx) => {
    // The feed lock first, like every writer: a push holds it while it locks entity rows.
    await tx.execute(sql`select 1 from app.sync_state for update`);
    let tombstones = 0;
    let highest = 0;
    for (const [entity, ids] of expired) {
      const { rows } = await tx.execute<{ change_seq: string }>(
        sql`delete from ${tableOf(entity)} where deleted_at < app.sync_retention_cutoff()
              and id = any(${`{${ids.join(',')}}`}::uuid[])
            returning change_seq`,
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
}
