import type { Transaction } from '@enduva/db';
import { sessionLoad } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { requestRecompute } from './activity-load.js';
import { loadSettings } from './thresholds.js';

// Per-workout load (task 2.12, ADR-0006 → Strength sessions): a strength workout's session RPE mapped onto the user's
// load model (`srpe_if`; under TRIMP^exp converted with the default heart-rate reserve at threshold), computed in the
// transaction that writes the workout and stored in `app.workout_load`. It needs no thresholds or stream, so only the
// workout's version and the user's model mark a row stale.

type WorkoutInputs = {
  readonly local_date: string;
  /** Seconds from start to end; null while in progress. */
  readonly duration_s: number | null;
  readonly rpe: number | null;
  readonly version: number;
  readonly deleted: boolean;
  /** `workout_load.local_date` of the last computation. */
  readonly loaded_date: string | null;
};

/**
 * Recomputes the load of a workout of the transaction's user and, unless `request` is false (the recompute job),
 * requests the series from the earlier of its old and new day on. A deleted workout keeps its row, so its old day is
 * known, and only requests the series of that day.
 */
export async function refreshWorkoutLoad(tx: Transaction, workoutId: string, request = true): Promise<void> {
  const { rows } = await tx.execute<WorkoutInputs>(
    sql`select app.local_date(w.started_at, w.time_zone)::text as local_date,
               extract(epoch from w.ended_at - w.started_at)::float8 as duration_s, w.rpe, w.version,
               w.deleted_at is not null as deleted, l.local_date::text as loaded_date
        from app.workouts w left join app.workout_load l on l.workout_id = w.id
        where w.id = ${workoutId}`,
  );
  const workout = rows[0];
  if (workout === undefined) return;
  if (request) {
    const days = [workout.loaded_date, workout.deleted ? null : workout.local_date].filter((d) => d !== null);
    if (days.length > 0) await requestRecompute(tx, days.sort()[0]!);
  }
  if (workout.deleted) return;
  const settings = await loadSettings(tx);
  const load =
    workout.duration_s === null || workout.rpe === null
      ? null
      : sessionLoad({ sport: 'strength', durationS: workout.duration_s, rpe: workout.rpe }, {}, settings);
  await tx.execute(
    sql`insert into app.workout_load as l (workout_id, user_id, load_value, method, intensity_factor, workout_version,
                                           load_model, local_date, computed_at)
        values (${workoutId}, app.current_user_id(), ${load?.load ?? null}, ${load?.method ?? null},
                ${load?.intensityFactor ?? null}, ${workout.version}, ${settings.model}, ${workout.local_date}::date,
                now())
        on conflict (workout_id) do update set load_value = excluded.load_value, method = excluded.method,
          intensity_factor = excluded.intensity_factor, workout_version = excluded.workout_version,
          load_model = excluded.load_model, local_date = excluded.local_date, computed_at = excluded.computed_at`,
  );
}
