import type { ActivitySport } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type ActivityStream, observedHrMax, sessionLoad } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { refreshVo2maxEstimate } from '../vo2max/estimate.js';
import { loadSettings, thresholdsOn, thresholdsVersion } from './thresholds.js';

// Per-activity load on ingest (task 1.12b, ADR-0006): computed in the transaction that writes an activity or its
// stream, with the thresholds of the activity's local start day and the user's load model (#699), and stored in
// `app.activity_load`.

/** A stream bound to the `activity_streams.revision` its bytes were read or written for. */
export interface BoundActivityStream {
  readonly revision: string;
  readonly stream: ActivityStream;
}

/** Outcome of `refreshActivityLoad`: `stale_revision` means a concurrent stream change prevented a stale write. */
export type ActivityLoadRefreshResult = 'updated' | 'skipped' | 'stale_revision';

type LoadInputs = {
  readonly sport: ActivitySport;
  readonly local_date: string;
  readonly duration_s: number;
  readonly moving_time_s: number | null;
  readonly distance_m: number | null;
  readonly avg_heart_rate: number | null;
  readonly rpe: number | null;
  readonly version: number;
  readonly revision: string | null;
  readonly deleted: boolean;
  /** `activity_load.local_date` of the last computation. */
  readonly loaded_date: string | null;
  /** `activity_load.stream_revision` of the last computation. */
  readonly loaded_revision: string | null;
};

/** The optional fields of a session that are set. */
const present = (fields: Record<string, number | null>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as Record<string, number>;

/**
 * Asks the recompute job to refresh the transaction's user's training load from `fromDate` (`YYYY-MM-DD`) on: an
 * earlier pending day stays, and a strictly newer `requested_at` keeps the request after a run that started before it.
 */
export async function requestRecompute(tx: Transaction, fromDate: string): Promise<void> {
  await tx.execute(
    sql`insert into app.training_load_recompute as r (user_id, from_date, requested_at)
        values (app.current_user_id(), ${fromDate}::date, clock_timestamp())
        on conflict (user_id) do update
          set from_date = least(r.from_date, excluded.from_date),
              requested_at = greatest(excluded.requested_at, r.requested_at + interval '1 microsecond')`,
  );
}

/**
 * Recomputes the load of an activity of the transaction's user and, unless `request` is false (the recompute job),
 * requests the series from the earlier of its old and new day on. `boundStream` pairs stream bytes with the
 * `activity_streams.revision` they belong to; if the stored revision changed meanwhile, the write is skipped so a
 * calculation from an earlier revision is never stamped as a newer one. Without `boundStream`, an activity that has a
 * stored stream keeps its row, whose older activity version marks it stale for the recompute job, which reads the
 * stream from Storage. A deleted activity only requests the series of its old day.
 */
export async function refreshActivityLoad(
  tx: Transaction,
  activityId: string,
  boundStream?: BoundActivityStream,
  request = true,
): Promise<ActivityLoadRefreshResult> {
  const { rows } = await tx.execute<LoadInputs>(
    sql`select a.sport, app.local_date(a.started_at, a.time_zone)::text as local_date, a.duration_s,
               a.moving_time_s, a.distance_m, a.avg_heart_rate, a.rpe, a.version, s.revision,
               a.deleted_at is not null as deleted, l.local_date::text as loaded_date,
               l.stream_revision as loaded_revision
        from app.activities a left join app.activity_streams s on s.activity_id = a.id
          left join app.activity_load l on l.activity_id = a.id
        where a.id = ${activityId}`,
  );
  const activity = rows[0];
  if (activity === undefined) return 'skipped';
  const queueRecompute = async () => {
    if (!request) return;
    const days = [activity.loaded_date, activity.deleted ? null : activity.local_date].filter((d) => d !== null);
    if (days.length > 0) await requestRecompute(tx, days.sort()[0]!);
  };
  if (activity.deleted) {
    await queueRecompute();
    return 'skipped';
  }
  const expectedRevision = boundStream?.revision ?? null;
  // A replacement stream committed after the caller read `boundStream`: skip rather than stamp revision A as B.
  if (boundStream !== undefined && activity.revision !== expectedRevision) {
    await queueRecompute();
    return 'stale_revision';
  }
  const thresholds = await thresholdsOn(tx, activity.local_date);
  const summary = {
    sport: activity.sport,
    durationS: activity.duration_s,
    ...present({
      movingTimeS: activity.moving_time_s,
      distanceM: activity.distance_m,
      avgHeartRate: activity.avg_heart_rate,
      rpe: activity.rpe,
    }),
  };
  // The VO2max estimate needs only the summary (task 1.13), so it is current even while the load waits for its stream.
  await refreshVo2maxEstimate(tx, activityId, activity.version, summary, thresholds);
  if (activity.revision !== null && boundStream === undefined) {
    await queueRecompute();
    return 'skipped';
  }
  const settings = await loadSettings(tx);
  const load = sessionLoad(
    { ...summary, ...(boundStream === undefined ? {} : { stream: boundStream.stream }) },
    thresholds,
    settings,
  );
  // Guard at write time: the `where` on `select` rejects a stream replacement that committed after our initial read,
  // and (for the worker) the `where` on `do update` rejects one that committed while waiting on `activity_load`.
  const { rowCount } = await tx.execute(
    sql`insert into app.activity_load as l (activity_id, user_id, load_value, method, intensity_factor, is_estimate,
                                            activity_version, stream_revision, local_date, thresholds_version,
                                            computed_at, peak_hr_5s)
        select ${activityId}::uuid, app.current_user_id(), ${load?.load ?? null}::double precision,
               ${load?.method ?? null}::text, ${load?.intensityFactor ?? null}::double precision,
               ${load?.isEstimate ?? false}::boolean, ${activity.version}::bigint, ${expectedRevision}::uuid,
               ${activity.local_date}::date, ${thresholdsVersion(thresholds, settings)}::text, now(), ${boundStream ? observedHrMax([boundStream.stream]) : null}::double precision
        where (select s.revision from app.activity_streams s where s.activity_id = ${activityId})
              is not distinct from ${expectedRevision}::uuid
        on conflict (activity_id) do update set load_value = excluded.load_value, method = excluded.method,
          intensity_factor = excluded.intensity_factor, is_estimate = excluded.is_estimate,
          activity_version = excluded.activity_version, stream_revision = excluded.stream_revision,
          local_date = excluded.local_date, thresholds_version = excluded.thresholds_version,
          computed_at = excluded.computed_at, peak_hr_5s = excluded.peak_hr_5s
        ${request ? sql`` : sql`where l.stream_revision is not distinct from ${activity.loaded_revision}::uuid`}`,
  );
  // Queue after writing `activity_load`. Every caller holds the user's feed lock first (ADR-0006), so this order is safe.
  await queueRecompute();
  return (rowCount ?? 0) === 0 ? 'stale_revision' : 'updated';
}
