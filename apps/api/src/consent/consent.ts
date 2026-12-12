// Consent enforcement (task 0.13a, 02-architecture → AI → health-data consent at every processing step).
//
// - Request path: every endpoint that ingests, processes or reads health data calls `assertHealthDataConsent(tx)` in
//   its request transaction before it writes or reads (sync and the synced REST reads use `hasActiveConsent` or
//   `healthDataVisible` per entity, `GET /v1/me` leaves out the height). Deletes, share revocation, export and the id
//   indexes that deletion needs (`GET /v1/activities/index`, `GET /v1/workouts/index`) work without it.
// - Worker: every job that processes health data runs its work through `withHealthDataConsent`, so a job queued
//   before a withdrawal does nothing when it runs.
//
// Both lock the active consent row (`for share`) until their transaction ends. A withdrawal updates that row, so it
// waits for running ingestion and jobs, and nothing processes health data after the withdrawal has committed.
import type { ConsentPurpose, ConsentSource } from '@enduva/contracts';
import { type Database, type Transaction, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { isAccountActive } from '../account-deletion/purge.js';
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
  fn: (tx: Transaction, deadline: number) => Promise<T>,
  timeoutMs?: number,
): Promise<T | undefined> {
  const deadline = timeoutMs === undefined ? Infinity : performance.now() + timeoutMs;
  return withWorkerTx(db, userId, async (tx) => {
    if (timeoutMs !== undefined) {
      await tx.execute(sql`select set_config('transaction_timeout', ${`${timeoutMs}ms`}, true)`);
    }
    if ((await isAccountActive(tx)) && (await hasActiveConsent(tx, 'health_data'))) return fn(tx, deadline);
  });
}

/**
 * Sets the user's consent for one purpose, idempotently: granted with `consentVersion`, or withdrawn (`null`).
 * Granting a version over an active grant of another version withdraws the old one. Used by
 * `PUT /v1/me/consents/{purpose}` and by the privacy-log replay; runs as the API role.
 *
 * `times` are the replay's: the logged times, so a re-applied change keeps its original time (and with it the grace
 * period before withdrawn health data is purged). The database keeps them no later than now, and a revocation no
 * earlier than its grant (keep_revocation and consent_grant_time, 20261201033648_consent_revocation_time.sql).
 * Without them, the database stamps the times itself.
 */
export async function setConsent(
  tx: Transaction,
  purpose: ConsentPurpose,
  consentVersion: string | null,
  source: ConsentSource,
  times: { readonly revokedAt?: Date | string; readonly grantedAt?: Date | string } = {},
): Promise<void> {
  const named = times.revokedAt !== undefined || times.grantedAt !== undefined;
  const name = (setting: string, at: Date | string | undefined) =>
    tx.execute(
      sql`select set_config(${setting}, ${at === undefined ? '' : typeof at === 'string' ? at : at.toISOString()}, true)`,
    );
  if (named) {
    await name('app.revoked_at', times.revokedAt);
    await name('app.granted_at', times.grantedAt);
  }
  // A grant withdraws only an active grant of another version; a withdrawal withdraws any.
  await tx.execute(
    sql`update app.consents set revoked_at = now(), revoked_source = ${source}
        where user_id = app.current_user_id() and purpose = ${purpose} and revoked_at is null
          ${consentVersion === null ? sql`` : sql`and consent_version <> ${consentVersion}`}`,
  );
  if (consentVersion !== null)
    await tx.execute(
      sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
          values (app.current_user_id(), ${purpose}, ${consentVersion}, ${source})
          on conflict (user_id, purpose) where revoked_at is null do nothing`,
    );
  // Transaction-local; cleared so nothing else in the transaction is stamped with them.
  if (named) {
    await name('app.revoked_at', undefined);
    await name('app.granted_at', undefined);
  }
}
