import { buffer } from 'node:stream/consumers';

import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { type ActivityStream, dailyLoadSeries, type DatedLoad } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../consent/consent.js';
import { parseStream, STREAM_BUCKET, streamObjectPath } from '../activities/streams.js';
import type { Storage } from '../storage/storage.js';
import { refreshActivityLoad, requestRecompute } from './activity-load.js';
import { thresholdsOn, thresholdsVersion } from './thresholds.js';
import { refreshWorkoutLoad } from './workout-load.js';

// The recompute job (tasks 1.12b and 2.12, ADR-0006): drains `app.training_load_recompute`, which every load-changing
// write fills (an activity, its stream, a workout, a threshold). Per user it refreshes the stale activity and workout
// loads from the requested day on, then rewrites the daily series with CTL, ATL and TSB from that day to today.

/** Users per run; the rest wait for the next. */
const USERS_PER_RUN = 50;

/** Take the same per-user feed lock as sync push, before touching session loads or the recompute queue (ADR-0006). */
async function lockSyncFeed(tx: Transaction): Promise<void> {
  const { rows } = await tx.execute(sql`select 1 from app.sync_state where user_id = app.current_user_id() for update`);
  // Usually there is already a feed row and recomputing advances no sync sequence. A threshold change can queue
  // work before the first sync write. Use the allocator to serialize with that first write even then.
  if (rows.length === 0) await tx.execute(sql`select app.sync_begin()`);
}

/** The stored stream of an activity, or undefined if its object is gone. */
async function readStream(storage: Storage, userId: string, activityId: string, revision: string) {
  const body = await storage.open(STREAM_BUCKET, streamObjectPath(userId, activityId, revision));
  return body === undefined ? undefined : (parseStream(await buffer(body)) as ActivityStream);
}

/**
 * Recomputes the loads of the live activities from `from` on whose inputs changed (the activity, its stream or the
 * thresholds valid on its day) and of the live workouts that changed.
 */
async function refreshStale(tx: Transaction, storage: Storage, userId: string, from: string): Promise<void> {
  const { rows } = await tx.execute<{
    id: string;
    local_date: string;
    revision: string | null;
    stale: boolean;
    thresholds_version: string | null;
  }>(
    sql`select a.id, app.local_date(a.started_at, a.time_zone)::text as local_date, s.revision,
               l.activity_id is null or l.local_date is null or l.activity_version <> a.version
                 or l.stream_revision is distinct from s.revision as stale,
               l.thresholds_version
        from app.activities a left join app.activity_streams s on s.activity_id = a.id
          left join app.activity_load l on l.activity_id = a.id
        where a.deleted_at is null and app.local_date(a.started_at, a.time_zone) >= ${from}::date`,
  );
  const versions = new Map<string, string>();
  for (const row of rows) {
    let version = versions.get(row.local_date);
    if (version === undefined) {
      version = thresholdsVersion(await thresholdsOn(tx, row.local_date));
      versions.set(row.local_date, version);
    }
    if (!row.stale && row.thresholds_version === version) continue;
    const stream = row.revision === null ? undefined : await readStream(storage, userId, row.id, row.revision);
    await refreshActivityLoad(tx, row.id, stream, false);
  }
  const { rows: workouts } = await tx.execute<{ id: string }>(
    sql`select w.id from app.workouts w left join app.workout_load l on l.workout_id = w.id
        where w.deleted_at is null and app.local_date(w.started_at, w.time_zone) >= ${from}::date
          and (l.workout_id is null or l.local_date is null or l.workout_version <> w.version)`,
  );
  for (const { id } of workouts) await refreshWorkoutLoad(tx, id, false);
}

/**
 * Rewrites the daily series up to the latest of `today`, the last session and the last stored day (a future-dated
 * session that moved or went away leaves its day behind, which goes back to its decayed values): from the day after
 * the latest stored day before `from`, seeded with its CTL and ATL; without one, at 0 from the first session
 * (ADR-0006), or from an earlier stored day that has to go back to zero (a deleted first session).
 */
async function writeSeries(tx: Transaction, from: string, today: string): Promise<void> {
  const seed = (
    await tx.execute<{ next: string; ctl: number; atl: number }>(
      sql`select (date + 1)::text as next, ctl, atl from app.daily_training_load
          where user_id = app.current_user_id() and date < ${from}::date order by date desc limit 1`,
    )
  ).rows[0];
  const { rows: sessions } = await tx.execute<DatedLoad & Record<string, unknown>>(
    sql`select l.local_date::text as date, l.load_value as load, l.method, a.sport, l.is_estimate as "isEstimate"
        from app.activity_load l join app.activities a on a.id = l.activity_id
        where a.deleted_at is null and l.load_value is not null
          and l.local_date >= ${seed?.next ?? '-infinity'}::date
        union all
        select l.local_date::text, l.load_value, l.method, 'strength', false
        from app.workout_load l join app.workouts w on w.id = l.workout_id
        where w.deleted_at is null and l.load_value is not null
          and l.local_date >= ${seed?.next ?? '-infinity'}::date
        order by date`,
  );
  const stored = (
    await tx.execute<{ first: string | null; last: string | null }>(
      sql`select min(date)::text as first, max(date)::text as last from app.daily_training_load
          where user_id = app.current_user_id()`,
    )
  ).rows[0]!;
  const to = [today, sessions.at(-1)?.date, stored.last ?? undefined]
    .filter((d) => d !== undefined)
    .sort()
    .at(-1)!;
  let start = seed?.next;
  if (start === undefined) {
    start = [sessions[0]?.date, stored.first ?? undefined].filter((d) => d !== undefined).sort()[0];
    if (start === undefined) return;
  }
  if (to < start) return;
  const days = dailyLoadSeries(sessions, {
    from: start,
    to,
    ...(seed === undefined ? {} : { seed: { ctl: seed.ctl, atl: seed.atl } }),
  });
  await tx.execute(
    sql`insert into app.daily_training_load (user_id, date, load, ctl, atl, tsb)
        select app.current_user_id(), r.date, r.load, r.ctl, r.atl, r.tsb
        from jsonb_to_recordset(${JSON.stringify(days)}::jsonb)
          as r(date date, load double precision, ctl double precision, atl double precision, tsb double precision)
        on conflict (user_id, date) do update
          set load = excluded.load, ctl = excluded.ctl, atl = excluded.atl, tsb = excluded.tsb`,
  );
}

/**
 * Works the pending recompute of the transaction's user, if any, and removes the request unless a newer one arrived
 * meanwhile. Returns whether there was one.
 */
async function recomputeUserLoad(tx: Transaction, storage: Storage, userId: string): Promise<boolean> {
  const pending = (
    await tx.execute<{ from_date: string; requested_at: string; today: string }>(
      sql`select r.from_date::text, r.requested_at::text, app.local_date(now(), p.time_zone)::text as today
          from app.training_load_recompute r join app.profiles p on p.user_id = r.user_id
          where r.user_id = app.current_user_id()`,
    )
  ).rows[0];
  if (pending === undefined) return false;
  await refreshStale(tx, storage, userId, pending.from_date);
  await writeSeries(tx, pending.from_date, pending.today);
  await tx.execute(
    sql`delete from app.training_load_recompute
        where user_id = app.current_user_id() and requested_at = ${pending.requested_at}::timestamptz`,
  );
  return true;
}

/**
 * The job's work for one user, in its own transaction. Health data (task 0.13a): nothing is recomputed without an
 * active `health_data` consent, which stays locked while it runs. Without one the request stays, moved to the back of
 * the queue so it doesn't hold up other users, and is worked after a new grant. Returns whether it was worked.
 */
export function recomputeConsentedUserLoad(db: Database, storage: Storage, userId: string): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockSyncFeed(tx);
    if (await hasActiveConsent(tx, 'health_data')) return recomputeUserLoad(tx, storage, userId);
    await tx.execute(
      sql`update app.training_load_recompute set requested_at = clock_timestamp()
          where user_id = app.current_user_id()`,
    );
    return false;
  });
}

/**
 * Works the workout-load backfill marker of `userId` (task 2.12, …_strength_training_load_backfill
 * migration) in its own transaction, then removes it. With an active `health_data` consent it rewrites the series from
 * the user's first live workout or stored workout load on, computing missing or stale workout loads, and works that request at once so an
 * older worker can't drain it in between. The series is rewritten even when every load is current: an older worker may
 * have drained a request the new API wrote and left a series without strength sessions. Without the consent it reads
 * no health data and only turns the marker into a request from the start, which the job works after a new grant.
 */
export function backfillUserWorkoutLoads(db: Database, storage: Storage, userId: string): Promise<void> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockSyncFeed(tx);
    if (await hasActiveConsent(tx, 'health_data')) {
      // From the earliest live workout or stored workout load: a workout the old API moved to a later day still has
      // its load on the old day, which the rewrite has to clear before the refresh moves it.
      const from = (
        await tx.execute<{ from: string | null }>(
          sql`select least(
                (select min(app.local_date(started_at, time_zone)) from app.workouts where deleted_at is null),
                (select min(local_date) from app.workout_load where user_id = app.current_user_id())
              )::text as from`,
        )
      ).rows[0]!.from;
      if (from !== null) {
        await requestRecompute(tx, from);
        await recomputeUserLoad(tx, storage, userId);
      }
    } else {
      await requestRecompute(tx, '-infinity');
    }
    await tx.execute(sql`delete from app.workout_load_backfill where user_id = app.current_user_id()`);
  });
}

/**
 * One run of the job: first the users still to backfill, then the users with a pending recompute; a failing user keeps
 * their marker or request. Returns the users done.
 */
export async function recomputePendingLoads(
  db: Database,
  storage: Storage,
  onError: (error: unknown) => void,
): Promise<number> {
  let done = 0;
  const { rows: backfill } = await withWorkerScanTx(db, (tx) =>
    tx.execute<{ user_id: string }>(sql`select user_id from app.workout_load_backfill limit ${USERS_PER_RUN}`),
  );
  for (const { user_id: userId } of backfill) {
    try {
      await backfillUserWorkoutLoads(db, storage, userId);
      done++;
    } catch (error) {
      onError(error);
    }
  }
  const { rows } = await withWorkerScanTx(db, (tx) =>
    tx.execute<{ user_id: string }>(
      sql`select user_id from app.training_load_recompute order by requested_at limit ${USERS_PER_RUN}`,
    ),
  );
  for (const { user_id: userId } of rows) {
    try {
      if (await recomputeConsentedUserLoad(db, storage, userId)) done++;
    } catch (error) {
      onError(error);
    }
  }
  return done;
}
