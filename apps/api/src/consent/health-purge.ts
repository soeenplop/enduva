// Health-data purge after a withdrawn consent (issue #212, task G1.3, ADR-0007; 02-architecture → health-data
// consent). Once the `health_data` consent has been withdrawn for 30 days without a new grant, the worker deletes the
// user's health data:
//
// 1. Under the consent endpoint's lock for the user's `health_data` purpose (a grant waits, or came first and ends
//    the purge), it checks that the purge is due and writes a `health_data_purge` event with the cutoff (the
//    transaction's time) to the privacy event log. Durable before anything is deleted.
// 2. In the same transaction `app.purge_health_data(cutoff)` deletes the rows created before the cutoff and records
//    the purge in app.health_data_purges (supabase/migrations/…_health_data_purge_security.sql says what is deleted).
// 3. After the commit it removes the user's objects last written before the cutoff in every health-data bucket and
//    marks them removed. If that fails, the next run retries it.
//
// The privacy-log replay applies each logged purge with its cutoff (`replayHealthDataPurge`): the event is the proof
// that the purge was due, so it doesn't depend on the restored consent rows. A restore of the database or of Storage
// therefore doesn't bring purged health data back, and the same cutoff deletes nothing created after it, so data from
// a later grant stays.
import { type Database, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { requireBinding } from '../privacy-log/binding.js';
import type { PrivacyLog } from '../privacy-log/log.js';
import type { Storage } from '../storage/storage.js';

/**
 * The buckets that hold health data, each under `<user_id>/`: activity streams (STREAM_BUCKET), imported activity
 * files (IMPORT_BUCKET) and meal photos (MEAL_PHOTO_BUCKET). Literals, so the replay command doesn't load those
 * modules; a test checks that they match.
 */
export const HEALTH_DATA_BUCKETS = ['activity-streams', 'activity-files', 'meal-photos'] as const;

export interface HealthPurgeDeps {
  /** As the worker login. */
  readonly db: Database;
  readonly storage: Pick<Storage, 'listUnder' | 'remove'>;
}

/** A timestamp as exact Postgres text (microseconds, UTC), so a cutoff survives the round trip unchanged. */
const exactTime = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);

/**
 * Removes the user's objects last written before `before` in every health-data bucket, then marks the purge's objects
 * removed, unless a later purge has moved its cutoff meanwhile (that one removes its own).
 */
async function removeObjects(deps: HealthPurgeDeps, userId: string, before: string): Promise<void> {
  const cutoff = new Date(before);
  for (const bucket of HEALTH_DATA_BUCKETS) {
    const paths = (await deps.storage.listUnder(bucket, userId))
      .filter((object) => object.updatedAt < cutoff)
      .map((object) => object.path);
    if (paths.length > 0) await deps.storage.remove(bucket, paths);
  }
  await withWorkerTx(deps.db, userId, (tx) =>
    tx.execute(
      sql`update app.health_data_purges set objects_removed_at = now()
          where user_id = app.current_user_id() and objects_removed_at is null
            and purged_before <= ${before}::timestamptz`,
    ),
  );
}

/**
 * Applies a logged purge to a restored system: deletes the user's health data created before `before` (exact
 * timestamp text, from the event) in the database (`app.replay_health_data_purge`, which needs no consent proof
 * beyond the event) and in Storage, whose backup can differ from the database's, so it is always checked. Resolves to
 * whether any database row changed. Running it again changes nothing. The worker's own purge is
 * `runHealthDataPurges`.
 */
export async function replayHealthDataPurge(deps: HealthPurgeDeps, userId: string, before: string): Promise<boolean> {
  const { rows } = await withWorkerTx(deps.db, userId, (tx) =>
    tx.execute<{ changed: boolean }>(sql`select app.replay_health_data_purge(${before}::timestamptz) as changed`),
  );
  await removeObjects(deps, userId, before);
  return rows[0]?.changed === true;
}

export interface HealthPurgeRunDeps extends HealthPurgeDeps {
  /** The privacy event log, or `disabled` (PRIVACY_LOG_ENABLED=false: purges are not logged, ADR-0007 → Modes). */
  readonly log: PrivacyLog | 'disabled';
}

/**
 * Purges one user whose purge is due (steps 1 and 2 above), in one transaction. Resolves to the cutoff, or undefined
 * if the purge is no longer due (a grant came first).
 */
async function purgeDue(deps: HealthPurgeRunDeps, userId: string): Promise<string | undefined> {
  return withWorkerTx(deps.db, userId, async (tx) => {
    // The lock `PUT /v1/me/consents/health_data` takes before its log write: changes of the purpose and the purge run
    // one at a time, so a grant either commits first (the check below sees it) or waits for the purge's commit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`consent:${userId}:health_data`}, 0))`);
    // Due as app.due_health_data_purges() says, re-checked under the lock: also not purged since the withdrawal, so a
    // second worker that listed the user before the first one committed skips it.
    const { rows } = await tx.execute<{ before: string; due: boolean }>(
      sql`select ${exactTime('now()')} as before,
                 coalesce(bool_and(c.revoked_at is not null) and max(c.revoked_at) <= now() - interval '30 days'
                          and not exists (select from app.health_data_purges h
                                          where h.user_id = app.current_user_id()
                                            and h.purged_before >= max(c.revoked_at)), false)
                   as due
          from app.consents c where c.user_id = app.current_user_id() and c.purpose = 'health_data'`,
    );
    const { before, due } = rows[0]!;
    if (!due) return undefined;
    // Durable in the privacy event log before anything is deleted, so a restore can't bring the data back.
    if (deps.log !== 'disabled')
      await deps.log.append({ type: 'health_data_purge', userId, before }, undefined, await requireBinding(tx));
    const { rows: purged } = await tx.execute<{ purged: boolean }>(
      sql`select app.purge_health_data(${before}::timestamptz) as purged`,
    );
    return purged[0]?.purged === true ? before : undefined;
  });
}

export interface HealthPurgeCounts {
  /** Users whose health data was purged in this run. */
  readonly purged: number;
  /** Earlier purges whose Storage objects were removed in this run. */
  readonly objects: number;
  /** Users whose purge or object removal failed; they are retried on the next run. */
  readonly failed: number;
}

/**
 * Runs once: first the object removals that earlier purges left pending, then every purge that is due (at most
 * `limit` of each), each user on its own. A failure is reported to `onError` and retried on the next run.
 */
export async function runHealthDataPurges(
  deps: HealthPurgeRunDeps,
  onError: (error: unknown) => void,
  limit = 20,
): Promise<HealthPurgeCounts> {
  let purged = 0;
  let objects = 0;
  let failed = 0;
  const { rows: pending } = await withWorkerScanTx(deps.db, (tx) =>
    tx.execute<{ user_id: string; before: string }>(
      sql`select user_id, ${exactTime('purged_before')} as before from app.health_data_purges
          where objects_removed_at is null order by purged_before limit ${limit}`,
    ),
  );
  for (const row of pending) {
    try {
      await removeObjects(deps, row.user_id, row.before);
      objects += 1;
    } catch (error) {
      failed += 1;
      onError(error);
    }
  }
  const { rows: due } = await withWorkerScanTx(deps.db, (tx) =>
    tx.execute<{ user_id: string }>(sql`select app.due_health_data_purges(${limit}) as user_id`),
  );
  for (const { user_id: userId } of due) {
    try {
      const before = await purgeDue(deps, userId);
      if (before === undefined) continue;
      purged += 1;
      await removeObjects(deps, userId, before);
    } catch (error) {
      failed += 1;
      onError(error);
    }
  }
  return { purged, objects, failed };
}
