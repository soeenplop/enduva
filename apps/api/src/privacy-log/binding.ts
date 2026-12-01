// Which privacy event log the main database belongs to (task G1.3, ADR-0007). The log lives on its own volume; if that
// volume is lost, a deploy recreates the log empty and provisions it again. An empty log is indistinguishable from
// one without events, so the main database keeps the identity of its log (app.privacy_log_binding; the log's own is
// privacy_log_instance), and nothing writes, reconciles or replays privacy events until that binding exists and the
// connection used reaches the bound log.
//
// The binding is only ever made explicitly: by the provisioning run that created the log (first deploy), or by an
// operator naming the expected identity to the replay after a restore of a database without a binding.
import { type Database, type Transaction, withWorkerScanTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { PrivacyLogMismatchError } from './log.js';

export { PrivacyLogMismatchError } from './log.js';

/** The main database isn't bound to a privacy event log yet. */
export class PrivacyLogUnboundError extends Error {
  override readonly name = 'PrivacyLogUnboundError';

  constructor() {
    super(
      'The database is not bound to a privacy event log yet: provisioning binds it when it creates the log; after a restore, name the expected log to the replay (ADR-0007)',
    );
  }
}

/** The bound log identity, or `PrivacyLogUnboundError`. Any role that may read the binding (API, worker). */
export async function requireBinding(tx: Transaction): Promise<string> {
  const { rows } = await tx.execute<{ log_instance: string }>(sql`select log_instance from app.privacy_log_binding`);
  const bound = rows[0]?.log_instance;
  if (bound === undefined) throw new PrivacyLogUnboundError();
  return bound;
}

/** The bound log identity, read as the worker. */
export const readBinding = (db: Database): Promise<string> => withWorkerScanTx(db, requireBinding);

/**
 * Binds the database to the log `instance` if it isn't bound yet; rejects with `PrivacyLogMismatchError` if it is
 * bound to another one. As the worker, in `tx`. Only for an explicit bind (see above).
 */
export async function bindInstance(tx: Transaction, instance: string): Promise<void> {
  await tx.execute(
    sql`insert into app.privacy_log_binding (log_instance) values (${instance}::uuid) on conflict do nothing`,
  );
  if ((await requireBinding(tx)) !== instance) throw new PrivacyLogMismatchError();
}
