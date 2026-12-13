// The strength block of an AI context (#518): the finished strength workouts before a point in time, as aggregates
// (when, how long, working sets, volume, muscle groups, RPE, load), so an analysis can account for fatigue, e.g. leg day
// before a run. No titles, notes or exercise names: muscle groups come from the exercise library's fixed list.
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { round } from './round.js';

/** Days of strength workouts. */
export const STRENGTH_DAYS = 14;
/** Most workouts. */
export const STRENGTH_MAX_WORKOUTS = 10;
/** Most muscle groups per workout (by working sets). */
export const STRENGTH_MAX_MUSCLES = 5;

type N = number | null;

export interface StrengthSession {
  /** Hours from the workout's start to `before`. */
  readonly hoursBefore: number;
  readonly durationMin: N;
  /** Completed sets that are not warm-ups. */
  readonly workingSets: number;
  /** Sum of weight × reps of the working sets, in kg. */
  readonly volumeKg: number;
  /** Primary muscle groups with their working sets, most first. */
  readonly muscles: Readonly<Record<string, number>>;
  readonly rpe: N;
  readonly load: N;
}

export interface StrengthScope {
  /** Workouts that started before this instant (ISO 8601). */
  readonly before: string;
  readonly days?: number | undefined;
}

/** Working sets, volume and muscle groups of each workout in `workoutIds` (at least one). */
export async function workoutVolumes(
  tx: Transaction,
  workoutIds: readonly string[],
): Promise<Map<string, Pick<StrengthSession, 'workingSets' | 'volumeKg' | 'muscles'>>> {
  const ids = sql.join(
    workoutIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const working = sql`s.deleted_at is null and s.completed_at is not null and s.kind <> 'warmup'`;
  const { rows: totals } = await tx.execute<{ workout_id: string; sets: number; volume: number }>(
    sql`select we.workout_id, count(*)::int as sets,
               coalesce(sum(s.weight_kg * s.reps), 0)::float8 as volume
        from app.workout_exercises we join app.workout_sets s on s.workout_exercise_id = we.id and ${working}
        where we.deleted_at is null and we.workout_id in (${ids})
        group by we.workout_id`,
  );
  const { rows: muscles } = await tx.execute<{ workout_id: string; muscle: string; sets: number }>(
    sql`select we.workout_id, m.muscle, count(*)::int as sets
        from app.workout_exercises we join app.workout_sets s on s.workout_exercise_id = we.id and ${working}
          join app.exercises e on e.id = we.exercise_id cross join lateral unnest(e.primary_muscles) as m(muscle)
        where we.deleted_at is null and we.workout_id in (${ids})
        group by we.workout_id, m.muscle
        order by we.workout_id, sets desc, m.muscle`,
  );
  return new Map(
    workoutIds.map((id) => {
      const total = totals.find((t) => t.workout_id === id);
      return [
        id,
        {
          workingSets: total?.sets ?? 0,
          volumeKg: round(total?.volume ?? 0, 0)!,
          muscles: Object.fromEntries(
            muscles
              .filter((m) => m.workout_id === id)
              .slice(0, STRENGTH_MAX_MUSCLES)
              .map((m) => [m.muscle, m.sets]),
          ),
        },
      ];
    }),
  );
}

/** The finished workouts of the last `days` (default `STRENGTH_DAYS`) before `before`, newest first; undefined if none. */
export async function recentStrength(tx: Transaction, scope: StrengthScope): Promise<StrengthSession[] | undefined> {
  const before = sql`${scope.before}::timestamptz`;
  const { rows: workouts } = await tx.execute<{
    id: string;
    hours_before: number;
    duration_min: N;
    rpe: N;
    load: N;
  }>(
    sql`select w.id, extract(epoch from (${before} - w.started_at))::float8 / 3600 as hours_before,
               extract(epoch from (w.ended_at - w.started_at))::float8 / 60 as duration_min, w.rpe,
               l.load_value::float8 as load
        from app.workouts w left join app.workout_load l on l.workout_id = w.id
        where w.deleted_at is null and w.ended_at is not null and w.started_at < ${before}
          and w.started_at >= ${before} - make_interval(days => ${scope.days ?? STRENGTH_DAYS})
        order by w.started_at desc, w.id limit ${STRENGTH_MAX_WORKOUTS}`,
  );
  if (workouts.length === 0) return undefined;
  const volumes = await workoutVolumes(
    tx,
    workouts.map((w) => w.id),
  );
  return workouts.map((w) => ({
    hoursBefore: Math.round(w.hours_before),
    durationMin: round(w.duration_min, 0),
    ...volumes.get(w.id)!,
    rpe: w.rpe,
    load: round(w.load, 1),
  }));
}
