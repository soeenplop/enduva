import { buffer } from 'node:stream/consumers';

import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { type ActivityStream, dailyLoadSeries, type DatedLoad } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../consent/consent.js';
import { parseStream, STREAM_BUCKET, streamObjectPath } from '../activities/streams.js';
import type { Storage } from '../storage/storage.js';
import { refreshActivityLoad, requestRecompute } from './activity-load.js';
import { LOAD_RULES_VERSION, loadSettings, thresholdsOn, thresholdsVersion } from './thresholds.js';
import { refreshWorkoutLoad } from './workout-load.js';

// The recompute job (tasks 1.12b and 2.12, ADR-0006): drains `app.training_load_recompute`, which every load-changing
// write fills (an activity, its stream, a workout, a threshold, the load model or sex). Per user it refreshes the stale
// activity and workout loads from the requested day on, then rewrites the daily series with CTL, ATL and TSB from that
// day to today. One-off markers (`app.training_load_rebuild`, #699) rebuild a user's loads and series from the start.

/** Users per run; the rest wait for the next. */
const USERS_PER_RUN = 50;

/** A live activity whose `activity_streams` row points to a Storage object that could not be found. */
export interface MissingStream {
  readonly userId: string;
  readonly activityId: string;
  readonly revision: string;
}

export interface RecomputeOptions {
  /** Called when a live activity's stream row names a Storage object that is missing during recompute. */
  readonly onMissingStream?: (missing: MissingStream) => void;
}

type StaleActivityRow = {
  readonly id: string;
  readonly local_date: string;
  readonly loaded_date: string | null;
  readonly revision: string | null;
  readonly stale: boolean;
  readonly thresholds_version: string | null;
};

/** The earlier of two PostgreSQL date strings (`YYYY-MM-DD` or `'-infinity'`). */
function earlierDate(a: string | null | undefined, b: string | null | undefined): string | undefined {
  if (a == null) return b ?? undefined;
  if (b == null) return a;
  if (a === '-infinity' || b === '-infinity') return '-infinity';
  return a < b ? a : b;
}

/**
 * Take the same per-user feed lock as sync push, before touching session loads, the daily series or the recompute
 * queue (ADR-0006). This also serializes concurrent recompute workers for the same user.
 */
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

/** Re-reads one live activity's current stream revision and staleness state (e.g. after a concurrent upload or miss). */
async function readActivityState(tx: Transaction, activityId: string): Promise<StaleActivityRow | undefined> {
  const { rows } = await tx.execute<StaleActivityRow>(
    sql`select a.id, app.local_date(a.started_at, a.time_zone)::text as local_date,
               l.local_date::text as loaded_date, s.revision,
               l.activity_id is null or l.local_date is null or l.activity_version <> a.version
                 or l.stream_revision is distinct from s.revision as stale,
               l.thresholds_version
        from app.activities a left join app.activity_streams s on s.activity_id = a.id
          left join app.activity_load l on l.activity_id = a.id
        where a.id = ${activityId} and a.deleted_at is null`,
  );
  return rows[0];
}

/**
 * Recomputes the loads of the live activities from `from` on whose inputs changed (the activity, its stream or the
 * thresholds valid on its day) and of the live workouts that changed. Returns the earliest affected day of any
 * activity that could not be refreshed (missing Storage object or repeated concurrent stream replacement) so the
 * caller keeps the recompute request pending for recovery.
 */
async function refreshStale(
  tx: Transaction,
  storage: Storage,
  userId: string,
  from: string,
  options?: RecomputeOptions,
): Promise<{ readonly deferredFrom: string | undefined }> {
  const { rows } = await tx.execute<StaleActivityRow>(
    sql`select a.id, app.local_date(a.started_at, a.time_zone)::text as local_date,
               l.local_date::text as loaded_date, s.revision,
               l.activity_id is null or l.local_date is null or l.activity_version <> a.version
                 or l.stream_revision is distinct from s.revision as stale,
               l.thresholds_version
        from app.activities a left join app.activity_streams s on s.activity_id = a.id
          left join app.activity_load l on l.activity_id = a.id
        where a.deleted_at is null and app.local_date(a.started_at, a.time_zone) >= ${from}::date order by local_date, a.id`,
  );
  const settings = await loadSettings(tx);
  const versions = new Map<string, string>();
  const thresholdVersionFor = async (localDate: string, fresh = false): Promise<string> => {
    const cached = fresh ? undefined : versions.get(localDate);
    if (cached !== undefined) return cached;
    const version = thresholdsVersion(await thresholdsOn(tx, localDate), settings);
    versions.set(localDate, version);
    return version;
  };
  let deferredFrom: string | undefined;
  const defer = (row: Pick<StaleActivityRow, 'local_date' | 'loaded_date'>) => {
    deferredFrom = earlierDate(deferredFrom, earlierDate(row.local_date, row.loaded_date));
  };

  for (const row of rows) {
    const version = await thresholdVersionFor(row.local_date);
    if (!row.stale && row.thresholds_version === version) continue;

    let current: StaleActivityRow = row;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (current.revision === null) {
        const result = await refreshActivityLoad(tx, current.id, undefined, false);
        if (result !== 'stale_revision') break;
      } else {
        const stream = await readStream(storage, userId, current.id, current.revision);
        if (stream !== undefined) {
          const result = await refreshActivityLoad(tx, current.id, { revision: current.revision, stream }, false);
          if (result !== 'stale_revision') break;
        } else {
          // Storage returned missing: re-read DB to distinguish a superseded revision from a genuinely missing object.
          const latest = await readActivityState(tx, current.id);
          if (latest === undefined) break;
          if (latest.revision === current.revision) {
            options?.onMissingStream?.({ userId, activityId: latest.id, revision: current.revision });
            defer(latest);
            break;
          }
          const freshVersion = await thresholdVersionFor(latest.local_date, true);
          if (!latest.stale && latest.thresholds_version === freshVersion) break;
          if (attempt === 1) {
            defer(latest);
            break;
          }
          current = latest;
          continue;
        }
      }
      // Concurrent stream replacement prevented a stale write: check whether the uploader already left a current load,
      // and retry at most once if the row is still stale under the new revision.
      const latest = await readActivityState(tx, current.id);
      if (latest === undefined) break;
      const freshVersion = await thresholdVersionFor(latest.local_date, true);
      if (!latest.stale && latest.thresholds_version === freshVersion) break;
      if (attempt === 1) {
        defer(latest);
        break;
      }
      current = latest;
    }
  }
  const { rows: workouts } = await tx.execute<{ id: string }>(
    sql`select w.id from app.workouts w left join app.workout_load l on l.workout_id = w.id
        where w.deleted_at is null and app.local_date(w.started_at, w.time_zone) >= ${from}::date
          and (l.workout_id is null or l.local_date is null or l.workout_version <> w.version
               or l.load_model is distinct from ${settings.model}
               or (${settings.model} = 'trimp' and ${from}::date = '-infinity'::date))`,
  );
  for (const { id } of workouts) await refreshWorkoutLoad(tx, id, false);
  return { deferredFrom };
}

/**
 * Rewrites the daily series up to the latest of `today`, the last session and the last stored day (a future-dated
 * session that moved or went away leaves its day behind, which goes back to its decayed values): from the day after
 * the latest stored day before `from`, seeded with its CTL and ATL; without one, at 0 from the first session
 * (ADR-0006), or from an earlier stored day that has to go back to zero (a deleted first session). Unchanged days
 * are not rewritten, so a request kept queued for a missing stream doesn't churn the series on every scan.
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
    sql`insert into app.daily_training_load as d (user_id, date, load, ctl, atl, tsb)
        select app.current_user_id(), r.date, r.load, r.ctl, r.atl, r.tsb
        from jsonb_to_recordset(${JSON.stringify(days)}::jsonb)
          as r(date date, load double precision, ctl double precision, atl double precision, tsb double precision)
        on conflict (user_id, date) do update
          set load = excluded.load, ctl = excluded.ctl, atl = excluded.atl, tsb = excluded.tsb
          where (d.load, d.ctl, d.atl, d.tsb) is distinct from (excluded.load, excluded.ctl, excluded.atl, excluded.tsb)`,
  );
}

/**
 * Works the pending recompute of the transaction's user (or from `minFromDate` on during a backfill), if any. Removes
 * the request unless a newer one arrived meanwhile or an activity had to be deferred (e.g. missing stream object), in
 * which case the request stays queued from the earliest deferred day and moves to the back of the queue so a restored
 * or replaced stream repairs the series on a later run. Returns whether the request completed without deferral.
 */
async function recomputeUserLoad(
  tx: Transaction,
  storage: Storage,
  userId: string,
  options?: RecomputeOptions,
  minFromDate?: string,
): Promise<boolean> {
  const row = (
    await tx.execute<{ from_date: string | null; requested_at: string | null; today: string }>(
      sql`select r.from_date::text, r.requested_at::text, app.local_date(now(), p.time_zone)::text as today
          from app.profiles p left join app.training_load_recompute r on r.user_id = p.user_id
          where p.user_id = app.current_user_id()`,
    )
  ).rows[0];
  if (row === undefined) return false;
  const pending =
    row.from_date !== null && row.requested_at !== null
      ? { fromDate: row.from_date, requestedAt: row.requested_at }
      : undefined;
  const fromDate = earlierDate(pending?.fromDate, minFromDate);
  if (fromDate === undefined) return false;
  const { deferredFrom } = await refreshStale(tx, storage, userId, fromDate, options);
  await writeSeries(tx, fromDate, row.today);
  if (deferredFrom !== undefined) {
    if (pending !== undefined) {
      const { rowCount } = await tx.execute(
        sql`update app.training_load_recompute
            set from_date = ${deferredFrom}::date,
                requested_at = greatest(clock_timestamp(), requested_at + interval '1 microsecond')
            where user_id = app.current_user_id()
              and requested_at = ${pending.requestedAt}::timestamptz
              and from_date = ${pending.fromDate}::date`,
      );
      if ((rowCount ?? 0) === 0) await requestRecompute(tx, deferredFrom);
    } else {
      await requestRecompute(tx, deferredFrom);
    }
    return false;
  }
  if (pending !== undefined) {
    await tx.execute(
      sql`delete from app.training_load_recompute
          where user_id = app.current_user_id()
            and requested_at = ${pending.requestedAt}::timestamptz
            and from_date = ${pending.fromDate}::date`,
    );
  }
  return true;
}

/**
 * The job's work for one user, in its own transaction. Health data (task 0.13a): nothing is recomputed without an
 * active `health_data` consent, which stays locked while it runs. Without one the request stays, moved to the back of
 * the queue so it doesn't hold up other users, and is worked after a new grant. Returns whether it completed.
 */
export function recomputeConsentedUserLoad(
  db: Database,
  storage: Storage,
  userId: string,
  options?: RecomputeOptions,
): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockSyncFeed(tx);
    if (await hasActiveConsent(tx, 'health_data')) return recomputeUserLoad(tx, storage, userId, options);
    await tx.execute(
      sql`update app.training_load_recompute
          set requested_at = greatest(clock_timestamp(), requested_at + interval '1 microsecond')
          where user_id = app.current_user_id()`,
    );
    return false;
  });
}

/**
 * Works the workout-load backfill marker of `userId` (task 2.12, …_strength_training_load_backfill
 * migration) in its own transaction, then removes it. Re-checks the marker under the per-user feed lock so a second
 * worker cannot re-run a backfill another worker already completed. With an active `health_data` consent it rewrites
 * the series from the user's first live workout or stored workout load on, computing missing or stale workout loads,
 * and works that request at once so an older worker can't drain it in between. The series is rewritten even when every
 * load is current: an older worker may have drained a request the new API wrote and left a series without strength
 * sessions. Without the consent it reads no health data and only turns the marker into a request from the start, which
 * the job works after a new grant. Returns whether a marker was present and worked.
 */
export function backfillUserWorkoutLoads(
  db: Database,
  storage: Storage,
  userId: string,
  options?: RecomputeOptions,
): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockSyncFeed(tx);
    const { rows: markers } = await tx.execute(
      sql`select 1 from app.workout_load_backfill where user_id = app.current_user_id()`,
    );
    if (markers.length === 0) return false;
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
      if (from !== null) await recomputeUserLoad(tx, storage, userId, options, from);
    } else {
      await requestRecompute(tx, '-infinity');
    }
    await tx.execute(sql`delete from app.workout_load_backfill where user_id = app.current_user_id()`);
    return true;
  });
}

/** The rebuild queue is hidden from workers predating its scoring rules during a rolling deploy. */
async function declareLoadRules(tx: Transaction): Promise<void> {
  await tx.execute(
    sql`select set_config('enduva.load_rules_version', ${String(LOAD_RULES_VERSION)}, true), set_config('enduva.load_series_version', '2', true)`,
  );
}

/**
 * Works the rebuild marker of `userId` (#699, …_trimp_load_model migration) in its own transaction, then removes it:
 * the load rules changed, so every activity and workout load is stale (`thresholds_version` and `workout_load.load_model`
 * tell) and the series is rewritten from its first day. Re-checks the marker under the per-user feed lock, like the
 * workout backfill. Without an active `health_data` consent it reads no health data and turns the marker into a request
 * from the start, worked after a new grant. Working a user twice gives the same rows. Returns whether a marker was
 * present and worked.
 */
export function rebuildUserLoads(
  db: Database,
  storage: Storage,
  userId: string,
  options?: RecomputeOptions,
): Promise<boolean> {
  return withWorkerTx(db, userId, async (tx) => {
    await lockSyncFeed(tx);
    await declareLoadRules(tx);
    const { rows: markers } = await tx.execute(
      sql`select 1 from app.training_load_rebuild where user_id = app.current_user_id()`,
    );
    if (markers.length === 0) return false;
    if (await hasActiveConsent(tx, 'health_data')) {
      await recomputeUserLoad(tx, storage, userId, options, '-infinity');
    } else {
      await requestRecompute(tx, '-infinity');
    }
    await tx.execute(sql`delete from app.training_load_rebuild where user_id = app.current_user_id()`);
    return true;
  });
}

/**
 * One run of the job: first the users still to rebuild or backfill, then the users with a pending recompute; a failing
 * user keeps their marker or request. Returns the users done.
 */
export async function recomputePendingLoads(
  db: Database,
  storage: Storage,
  onError: (error: unknown) => void,
  options?: RecomputeOptions,
): Promise<number> {
  let done = 0;
  const { rows: rebuild } = await withWorkerScanTx(db, async (tx) => {
    await declareLoadRules(tx);
    return tx.execute<{ user_id: string }>(sql`select user_id from app.training_load_rebuild limit ${USERS_PER_RUN}`);
  });
  for (const { user_id: userId } of rebuild) {
    try {
      if (await rebuildUserLoads(db, storage, userId, options)) done++;
    } catch (error) {
      onError(error);
    }
  }
  const { rows: backfill } = await withWorkerScanTx(db, (tx) =>
    tx.execute<{ user_id: string }>(sql`select user_id from app.workout_load_backfill limit ${USERS_PER_RUN}`),
  );
  for (const { user_id: userId } of backfill) {
    try {
      if (await backfillUserWorkoutLoads(db, storage, userId, options)) done++;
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
      if (await recomputeConsentedUserLoad(db, storage, userId, options)) done++;
    } catch (error) {
      onError(error);
    }
  }
  return done;
}
