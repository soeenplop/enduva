// Consent enforcement (task 0.13a, 02-architecture → AI → health-data consent at every processing step).
//
// - Request path: every endpoint that ingests or processes health data calls `assertHealthDataConsent(tx)` in its
//   request transaction before it writes. Today that is the body data in `PATCH /v1/me`; every ingestion endpoint
//   added later (activity/workout/diary/body sync pushes, file uploads) must call it too.
// - Worker: every job that processes health data runs its work through `withHealthDataConsent`, so a job queued
//   before a withdrawal does nothing when it runs.
//
// Both lock the active consent row (`for share`) until their transaction ends. A withdrawal updates that row, so it
// waits for running ingestion and jobs, and nothing processes health data after the withdrawal has committed.
import type { ConsentPurpose } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { withActiveUser } from '../account-deletion/purge.js';
import { ProblemException } from '../problem/problem.js';

/** The user (of the transaction) has an active consent for `purpose`, of any text version. Locks it, see above. */
export async function hasActiveConsent(tx: Transaction, purpose: ConsentPurpose): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`select 1 from app.consents
        where user_id = app.current_user_id() and purpose = ${purpose} and revoked_at is null
        for share`,
  );
  return rows.length > 0;
}

/** Request guard: `403 consent_required` unless the user has an active `health_data` consent. */
export async function assertHealthDataConsent(tx: Transaction): Promise<void> {
  if (!(await hasActiveConsent(tx, 'health_data'))) throw new ProblemException('consent_required');
}

/**
 * How every job that processes health data runs its work: like `withActiveUser`, and only while the user has an
 * active `health_data` consent. Resolves to `undefined` without running `fn` otherwise; the job then just ends.
 */
export function withHealthDataConsent<T>(
  db: Database,
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T | undefined> {
  return withActiveUser(db, userId, async (tx) => ((await hasActiveConsent(tx, 'health_data')) ? fn(tx) : undefined));
}
