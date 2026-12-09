// The strength overview of an AI context (#520): working sets and volume per muscle group over the last weeks against
// the weeks before (balance and progression), and the estimated 1RM trend of the most trained library exercises. No
// titles or notes; exercises by their global library key only, never a custom exercise (its name is the user's own).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { round } from './round.js';

/** Weeks of each of the two compared windows. */
export const STRENGTH_WINDOW_WEEKS = 4;
/** Most library exercises with a 1RM trend, by recent working sets. */
export const STRENGTH_MAX_EXERCISES = 6;
/** Sets with more reps don't estimate a 1RM (Epley gets unreliable). */
export const E1RM_MAX_REPS = 12;

type N = number | null;

export interface MuscleVolume {
  readonly muscle: string;
  readonly setsRecent: number;
  readonly setsPrevious: number;
  readonly volumeKgRecent: number;
  readonly volumeKgPrevious: number;
}

export interface ExerciseProgress {
  /** The global library key. */
  readonly exercise: string;
  /** Best estimated 1RM (Epley) in kg of each window. */
  readonly e1rmKgRecent: N;
  readonly e1rmKgPrevious: N;
}

export interface StrengthOverview {
  readonly workoutsRecent: number;
  readonly workoutsPrevious: number;
  /** Primary muscle groups from the library's fixed list, most recent sets first. */
  readonly muscles: readonly MuscleVolume[];
  readonly exercises: readonly ExerciseProgress[];
}

/** The overview before `before` (ISO 8601). Undefined without a finished workout in the two windows. */
export async function strengthOverview(
  tx: Transaction,
  scope: { readonly before: string },
): Promise<StrengthOverview | undefined> {
  const before = sql`${scope.before}::timestamptz`;
  const split = sql`${before} - make_interval(weeks => ${STRENGTH_WINDOW_WEEKS})`;
  const workouts = sql`w.deleted_at is null and w.ended_at is not null and w.started_at < ${before}
    and w.started_at >= ${before} - make_interval(weeks => ${2 * STRENGTH_WINDOW_WEEKS})`;
  const working = sql`we.deleted_at is null and s.deleted_at is null and s.completed_at is not null
    and s.kind <> 'warmup'`;
  const { rows: counts } = await tx.execute<{ recent: number; previous: number }>(
    sql`select count(*) filter (where w.started_at >= ${split})::int as recent,
               count(*) filter (where w.started_at < ${split})::int as previous
        from app.workouts w where ${workouts}`,
  );
  const count = counts[0] ?? { recent: 0, previous: 0 };
  if (count.recent + count.previous === 0) return undefined;
  const { rows: muscles } = await tx.execute<{
    muscle: string;
    sets_recent: number;
    sets_previous: number;
    volume_recent: number;
    volume_previous: number;
  }>(
    sql`select m.muscle,
               count(*) filter (where w.started_at >= ${split})::int as sets_recent,
               count(*) filter (where w.started_at < ${split})::int as sets_previous,
               coalesce(sum(s.weight_kg * s.reps) filter (where w.started_at >= ${split}), 0)::float8 as volume_recent,
               coalesce(sum(s.weight_kg * s.reps) filter (where w.started_at < ${split}), 0)::float8 as volume_previous
        from app.workouts w join app.workout_exercises we on we.workout_id = w.id
          join app.workout_sets s on s.workout_exercise_id = we.id
          join app.exercises e on e.id = we.exercise_id cross join lateral unnest(e.primary_muscles) as m(muscle)
        where ${workouts} and ${working}
        group by m.muscle order by sets_recent desc, sets_previous desc, m.muscle`,
  );
  const e1rm = sql`s.weight_kg * (1 + s.reps / 30.0)`;
  const { rows: exercises } = await tx.execute<{ slug: string; recent: N; previous: N }>(
    sql`select e.slug,
               max(${e1rm}) filter (where w.started_at >= ${split} and s.reps between 1 and ${E1RM_MAX_REPS})::float8 as recent,
               max(${e1rm}) filter (where w.started_at < ${split} and s.reps between 1 and ${E1RM_MAX_REPS})::float8 as previous
        from app.workouts w join app.workout_exercises we on we.workout_id = w.id
          join app.workout_sets s on s.workout_exercise_id = we.id
          join app.exercises e on e.id = we.exercise_id and e.owner_user_id is null
        where ${workouts} and ${working} and s.weight_kg > 0
        group by e.slug
        having bool_or(s.reps between 1 and ${E1RM_MAX_REPS})
        order by count(*) filter (where w.started_at >= ${split}) desc, count(*) desc, e.slug
        limit ${STRENGTH_MAX_EXERCISES}`,
  );
  return {
    workoutsRecent: count.recent,
    workoutsPrevious: count.previous,
    muscles: muscles.map((m) => ({
      muscle: m.muscle,
      setsRecent: m.sets_recent,
      setsPrevious: m.sets_previous,
      volumeKgRecent: round(m.volume_recent, 0)!,
      volumeKgPrevious: round(m.volume_previous, 0)!,
    })),
    exercises: exercises.map((e) => ({
      exercise: e.slug,
      e1rmKgRecent: round(e.recent, 1),
      e1rmKgPrevious: round(e.previous, 1),
    })),
  };
}
