// Deletions from the privacy event log (task G1.3, ADR-0007). `DELETE /v1/me` writes its event to the log before it
// records the deletion in app.account_deletions. If the process stops in between, the account would stay active with
// no marker for the purge to find. The worker therefore reads the log's deletions on every run and records each one
// that the database is missing, exactly as the request would have; the purge (./purge.ts) takes it from there. The
// privacy-log replay uses the same step after a restore.
import { type Database, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { readBinding } from '../privacy-log/binding.js';
import type { PrivacyLog } from '../privacy-log/log.js';
import { lockAccountStatus } from './purge.js';

/**
 * Records the user's deletion as `DELETE /v1/me` does: the marker (from which the session check refuses the account)
 * and revoked devices. Idempotent; as the worker, for that user only. `underLock` runs first, under the account lock.
 * Resolves to whether the marker was missing.
 */
export async function ensureDeletionMarker(
  db: Database,
  userId: string,
  underLock?: () => Promise<void>,
): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockAccountStatus(tx, 'exclusive');
    // E.g. the Auth deletion mark of an operator deletion, serialised with the other writers of the Auth metadata.
    await underLock?.();
    const { rows } = await tx.execute(
      sql`insert into app.account_deletions (user_id) values (app.current_user_id()) on conflict do nothing
          returning user_id`,
    );
    await tx.execute(sql`update app.devices set revoked_at = now() where revoked_at is null`);
    return rows.length > 0;
  });
}

/**
 * Brings the log's deletions into the database. Every run reads the user IDs of all deletion events, so an event that
 * committed late (its `seq` was allocated before another event's that committed first) is still found; a cursor over
 * `seq` would skip it. Users it has already handled since the worker started are not looked at again. Resolves to the
 * number of markers it had to record. Rejects if the database isn't bound or the log isn't its log.
 */
export class DeletionReconciler {
  private readonly handled = new Set<string>();

  constructor(
    private readonly log: PrivacyLog,
    private readonly db: Database,
  ) {}

  async run(): Promise<number> {
    // Only from the log this database is bound to (`PrivacyLogUnboundError`, `PrivacyLogMismatchError` otherwise).
    const instance = await readBinding(this.db);
    let recorded = 0;
    for (const userId of await this.log.deletedUserIds(instance)) {
      if (this.handled.has(userId)) continue;
      if (await ensureDeletionMarker(this.db, userId)) recorded += 1;
      this.handled.add(userId);
    }
    return recorded;
  }
}
