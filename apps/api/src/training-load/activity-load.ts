import type { ActivitySport } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type ActivityStream, sessionLoad } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { thresholdsOn, thresholdsVersion } from './thresholds.js';

// Per-activity load on ingest (task 1.12b, ADR-0006): computed in the transaction that writes an activity or its
// stream, with the thresholds of the activity's local start day, and stored in `app.activity_load`.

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
};

/** The optional fields of a session that are set. */
const present = (fields: Record<string, number | null>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as Record<string, number>;

/**
 * Recomputes the load of a live activity of the transaction's user. `stream` is the stream the transaction just
 * wrote; without one, an activity that has a stored stream keeps its row, whose older activity version marks it
 * stale for the recompute job, which reads the stream from Storage. A deleted or unknown activity is left alone.
 */
export async function refreshActivityLoad(tx: Transaction, activityId: string, stream?: ActivityStream): Promise<void> {
  const { rows } = await tx.execute<LoadInputs>(
    sql`select a.sport, (a.started_at at time zone a.time_zone)::date::text as local_date, a.duration_s,
               a.moving_time_s, a.distance_m, a.avg_heart_rate, a.rpe, a.version, s.revision
        from app.activities a left join app.activity_streams s on s.activity_id = a.id
        where a.id = ${activityId} and a.deleted_at is null`,
  );
  const activity = rows[0];
  if (activity === undefined || (activity.revision !== null && stream === undefined)) return;
  const thresholds = await thresholdsOn(tx, activity.local_date);
  const load = sessionLoad(
    {
      sport: activity.sport,
      durationS: activity.duration_s,
      ...present({
        movingTimeS: activity.moving_time_s,
        distanceM: activity.distance_m,
        avgHeartRate: activity.avg_heart_rate,
        rpe: activity.rpe,
      }),
      ...(stream === undefined ? {} : { stream }),
    },
    thresholds,
  );
  await tx.execute(
    sql`insert into app.activity_load as l (activity_id, user_id, load_value, method, intensity_factor, is_estimate,
                                            activity_version, stream_revision, thresholds_version, computed_at)
        values (${activityId}, app.current_user_id(), ${load?.load ?? null}, ${load?.method ?? null},
                ${load?.intensityFactor ?? null}, ${load?.isEstimate ?? false}, ${activity.version},
                ${activity.revision}, ${thresholdsVersion(thresholds)}, now())
        on conflict (activity_id) do update set load_value = excluded.load_value, method = excluded.method,
          intensity_factor = excluded.intensity_factor, is_estimate = excluded.is_estimate,
          activity_version = excluded.activity_version, stream_revision = excluded.stream_revision,
          thresholds_version = excluded.thresholds_version, computed_at = excluded.computed_at`,
  );
}
