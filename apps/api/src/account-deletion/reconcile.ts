// Deletions from the privacy event log (task G1.3, ADR-0007). `DELETE /v1/me` writes its event to the log before it
// records the deletion in app.account_deletions. If the process stops in between, the account would stay active with
// no marker for the purge to find. The worker therefore reads the log's deletions on every run and records each one
// that the database is missing, exactly as the request would have; the purge (./purge.ts) takes it from there. The
// privacy-log replay uses the same step after a restore.
import { type Database, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { PrivacyLog } from '../privacy-log/log.js';

/**
 * Records the user's deletion as `DELETE /v1/me` does: the marker (from which the session check refuses the account)
 * and revoked devices. Idempotent; as the worker, for that user only. Resolves to whether the marker was missing.
 */
export async function ensureDeletionMarker(db: Database, userId: string): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    const { rows } = await tx.execute(
      sql`insert into app.account_deletions (user_id) values (app.current_user_id()) on conflict do nothing
          returning user_id`,
    );
    await tx.execute(sql`update app.devices set revoked_at = now() where revoked_at is null`);
    return rows.length > 0;
  });
}

/**
 * Brings the log's deletions into the database, reading only events after the last one it handled (from the start
 * after a worker restart, which is cheap: a few rows per user). Resolves to the number of markers it had to record.
 */
export class DeletionReconciler {
  private after = 0n;

  constructor(
    private readonly log: PrivacyLog,
    private readonly db: Database,
  ) {}

  async run(): Promise<number> {
    let recorded = 0;
    for await (const event of this.log.events({ after: this.after })) {
      if (event.type === 'account_deletion' && (await ensureDeletionMarker(this.db, event.userId))) recorded += 1;
      this.after = event.seq;
    }
    return recorded;
  }
}
