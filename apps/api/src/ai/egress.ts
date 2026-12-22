// The egress gate (task 1.8, 02-architecture → AI architecture → Privacy & data processing): nothing is sent to the AI
// provider unless, checked right before the call, the account is active (not deleted, no deletion requested) and the
// user has both an active `health_data` consent and the active AI consent of the feature. It fails closed: a consent
// that was never given or has been withdrawn, or a missing profile, refuses the call.
//
// Like `withHealthDataConsent`, the check locks both consent rows (`for share`) until the transaction ends, and the
// provider call runs inside it. A withdrawal therefore waits for a call already in flight, and once it has committed
// no later call is sent. A job queued before the withdrawal finds no consent when it runs and is dropped, not sent.
// Account deletion is serialized the same way through `lockAccountStatus`, held from before the status read.
//
// The AI kill switch (`ai_kill_switch` in `app.feature_flags`, set in the admin area, ADR-0012) refuses every call
// while it is on, like a missing consent: worker jobs are dropped, and the request paths answer `ai_unavailable`
// (`assertAiSwitchedOn`). It is read in the egress transaction itself, uncached, so it applies from its commit on.
import type { Database, Transaction } from '@enduva/db';
import { withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { isAccountActive, lockAccountStatus } from '../account-deletion/purge.js';
import { hasActiveConsent } from '../consent/consent.js';
import { ProblemException } from '../problem/problem.js';
import { AI_FEATURES, type AiFeature } from './features.js';

/** Whether an admin has switched all AI egress off (the kill switch). */
export async function aiSwitchedOff(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute<{ off: boolean }>(
    sql`select exists (select from app.feature_flags where key = 'ai_kill_switch' and enabled) as off`,
  );
  return rows[0]!.off;
}

/** `503 ai_unavailable` while the kill switch is on, as when no provider is configured. */
export async function assertAiSwitchedOn(tx: Transaction): Promise<void> {
  if (await aiSwitchedOff(tx)) throw new ProblemException('ai_unavailable');
}

/** Whether `feature` may send the transaction user's data to the provider now. For request and worker transactions. */
export async function aiEgressAllowed(tx: Transaction, feature: AiFeature): Promise<boolean> {
  if (await aiSwitchedOff(tx)) return false;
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
