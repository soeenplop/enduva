// Which privacy event log the main database belongs to (task G1.3, ADR-0007). The log lives on its own volume; if that
// volume is lost, a deploy recreates the log empty and provisions it again. An empty log is indistinguishable from
// one without events, so the main database keeps the identity of its log (app.privacy_log_binding, created with the
// log: privacy_log_instance) and everything that writes or replays the log first checks it.
import { type Database, type Transaction, withWorkerScanTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { PrivacyLog } from './log.js';

/** The log is not the one the main database's history was written to (lost or replaced volume). */
export class PrivacyLogMismatchError extends Error {
  override readonly name = 'PrivacyLogMismatchError';

  constructor() {
    super('The privacy event log is not the one this database is bound to: restore it from its backup (ADR-0007)');
  }
}

async function boundInstance(tx: Transaction): Promise<string | undefined> {
  const { rows } = await tx.execute<{ log_instance: string }>(sql`select log_instance from app.privacy_log_binding`);
  return rows[0]?.log_instance;
}

/**
 * Request path, in the request transaction: rejects with `PrivacyLogMismatchError` if the database is bound to another
 * log. Not bound yet (the worker binds at its first run) passes.
 */
export async function assertLogBinding(tx: Transaction, log: PrivacyLog): Promise<void> {
  const bound = await boundInstance(tx);
  if (bound !== undefined && bound !== (await log.instanceId())) throw new PrivacyLogMismatchError();
}

/** Worker and replay: binds the database to the log on first sight, then rejects any other log. */
export async function bindPrivacyLog(db: Database, log: PrivacyLog): Promise<void> {
  const instance = await log.instanceId();
  const bound = await withWorkerScanTx(db, async (tx) => {
    await tx.execute(
      sql`insert into app.privacy_log_binding (log_instance) values (${instance}::uuid) on conflict do nothing`,
    );
    return boundInstance(tx);
  });
  if (bound !== instance) throw new PrivacyLogMismatchError();
}
