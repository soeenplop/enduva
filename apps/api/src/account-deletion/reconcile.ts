// The deletion marker of an account whose deletion this process finds elsewhere than in a request: at Supabase Auth
// (./auth-reconcile.ts), in the privacy event log after a restore (src/privacy-log/replay.ts) or from an operator
// (src/account-admin.ts). The purge (./purge.ts) takes it from there.
import { type Database, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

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
