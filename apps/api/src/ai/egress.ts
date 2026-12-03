// The egress gate (task 1.8, 02-architecture → AI architecture → Privacy & data processing): nothing is sent to the AI
// provider unless, checked right before the call, the account is active (not deleted, no deletion requested) and the
// user has both an active `health_data` consent and the active AI consent of the feature. It fails closed: a consent
// that was never given or has been withdrawn, or a missing profile, refuses the call.
//
// Like `withHealthDataConsent`, the check locks both consent rows (`for share`) until the transaction ends, and the
// provider call runs inside it. A withdrawal therefore waits for a call already in flight, and once it has committed
// no later call is sent. A job queued before the withdrawal finds no consent when it runs and is dropped, not sent.
// Account deletion is serialized the same way through `lockAccountStatus`, held from before the status read.
import type { Database, Transaction } from '@enduva/db';
import { withWorkerTx } from '@enduva/db';

import { isAccountActive, lockAccountStatus } from '../account-deletion/purge.js';
import { hasActiveConsent } from '../consent/consent.js';
import { AI_FEATURES, type AiFeature } from './features.js';

/** Whether `feature` may send the transaction user's data to the provider now. For request and worker transactions. */
export async function aiEgressAllowed(tx: Transaction, feature: AiFeature): Promise<boolean> {
  // Before the status read and the consent row locks (lock order: account, then consents); see `lockAccountStatus`.
  await lockAccountStatus(tx, 'shared');
  return (
    (await isAccountActive(tx)) &&
    (await hasActiveConsent(tx, 'health_data')) &&
    (await hasActiveConsent(tx, AI_FEATURES[feature].purpose))
  );
}

/**
 * How every AI job egresses: in a worker transaction for the user, running `fn` (which makes the provider call) only
 * while the gate allows it. Resolves to `undefined` without running `fn` otherwise; the job then just ends.
 */
export function withAiEgress<T>(
  db: Database,
  userId: string,
  feature: AiFeature,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T | undefined> {
  return withWorkerTx(db, userId, async (tx) => ((await aiEgressAllowed(tx, feature)) ? fn(tx) : undefined));
}
