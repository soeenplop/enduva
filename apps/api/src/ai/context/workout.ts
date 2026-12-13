// The workout blocks of an AI context (#520): one strength workout in detail for its analysis, and what it is compared
// with. For an analysis, exercise names come from the global library only (a custom exercise's name is the user's free
// text and is left out); the coach chat asks for them too (`identify`, #629). No titles, notes, times of day or sources.
//
// - workout: totals, volume per muscle group, and per exercise its working sets, top weight, estimated 1RM, the time
//   between completed sets, and the records it set against all earlier workouts.
// - progression: the latest earlier workouts with each exercise.
// Muscle balance over the last weeks is the strength overview's (strength-overview.ts).
import type { Transaction } from '@enduva/db';
import {
  estimateOneRepMax,
  isWorkingSet,
  setVolumeKg,
  type StrengthRecordKind,
  type StrengthSetKind,
} from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import { round } from './round.js';

/** Most exercises in the workout block. */
export const WORKOUT_MAX_EXERCISES = 15;
/** Most sets listed per exercise (the totals count all). */
export const WORKOUT_MAX_SETS = 8;
/** Earlier workouts per exercise in the progression block. */
export const PROGRESSION_SESSIONS = 3;
/** A longer gap between two completed sets is a break, not rest. */
const MAX_REST_S = 900;

type N = number | null;

export interface WorkoutSet {
  readonly kg: N;
  readonly reps: N;
  readonly durationS?: number;
  readonly rpe?: number;
  readonly rir?: number;
  /** `drop` or `failure`; normal sets carry none. */
  readonly kind?: 'drop' | 'failure';
}

export interface WorkoutExerciseContext {
  /** Only with `identify`. */
  readonly exerciseId?: string;
  /** The library name in the user's language; null for a custom exercise, unless with `identify`. */
  readonly name: string | null;
  readonly equipment: string;
  readonly primaryMuscles: readonly string[];
  readonly supersetGroup: number | null;
  readonly warmupSets: number;
  readonly workingSets: number;
  /** The working sets, at most `WORKOUT_MAX_SETS`. */
  readonly sets: readonly WorkoutSet[];
  readonly volumeKg: number;
  readonly topWeightKg: N;
  readonly bestE1rmKg: N;
  /** Median seconds between its completed sets (rest plus the set itself). */
  readonly medianRestS: N;
  /** Records beaten against all earlier workouts; none on the first time. */
  readonly newRecords?: readonly StrengthRecordKind[];
  /** No earlier workout has this exercise. */
  readonly firstTime?: true;
}

export interface WorkoutSessionContext {
  readonly durationMin: N;
  readonly workingSets: number;
  readonly volumeKg: number;
  readonly rpe: N;
  readonly load: N;
  readonly avgHeartRate: N;
  readonly maxHeartRate: N;
  readonly energyKcal: N;
  readonly medianRestS: N;
  /** Working sets and volume per primary muscle group, most sets first. */
  readonly muscles: Readonly<Record<string, { readonly sets: number; readonly volumeKg: number }>>;
  readonly exercises: readonly WorkoutExerciseContext[];
  /** Number of exercises with completed sets omitted from the block and its totals. */
  readonly exercisesOmitted?: number;
}

export interface ProgressionSession {
  readonly daysAgo: number;
  readonly workingSets: number;
  readonly topWeightKg: N;
  readonly bestE1rmKg: N;
  readonly volumeKg: number;
}

export interface ExerciseProgression {
  /** Index into `workout.exercises`. */
  readonly exercise: number;
  /** Newest first. */
  readonly previous: readonly ProgressionSession[];
}

export interface StoredWorkout {
  readonly started_at: string;
  readonly duration_min: N;
  readonly rpe: N;
  readonly load: N;
  readonly avg_heart_rate: N;
  readonly max_heart_rate: N;
  readonly energy_kcal: N;
}

/** The columns of a `StoredWorkout`, for a query over `app.workouts w`, with `local_date`, the start's local day. */
export const STORED_WORKOUT_COLUMNS = sql`to_jsonb(w.started_at) #>> '{}' as started_at,
  app.local_date(w.started_at, w.time_zone)::text as local_date,
  extract(epoch from (w.ended_at - w.started_at))::float8 / 60 as duration_min, w.rpe,
  l.load_value::float8 as load, w.avg_heart_rate, w.max_heart_rate, w.energy_kcal`;
/** The join `STORED_WORKOUT_COLUMNS` reads from. */
export const STORED_WORKOUT_JOIN = sql`left join app.workout_load l on l.workout_id = w.id`;

interface SetRow extends Record<string, unknown> {
  workout_exercise_id: string;
  exercise_id: string;
  name: string | null;
  equipment: string;
  primary_muscles: string[];
  superset_group: number | null;
  kind: StrengthSetKind;
  weight_kg: N;
  reps: N;
  duration_s: N;
  rpe: N;
  rir: N;
  completed_at: string;
}

interface BestRow extends Record<string, unknown> {
  exercise_id: string;
  max_weight: N;
  est_1rm: N;
  max_volume_set: N;
  max_reps: N;
}

/** Estimated 1RM in SQL, as `estimateOneRepMax` (Epley, the weight itself for one rep, up to 12 reps). */
const e1rm = sql`case when s.weight_kg > 0 and s.reps = 1 then s.weight_kg
                      when s.weight_kg > 0 and s.reps between 2 and 12 then s.weight_kg * (1 + s.reps / 30.0) end`;

/** Working sets of an exercise in a workout. */
const workingExerciseSets = sql`app.workout_exercises we
        join app.workout_sets s on s.workout_exercise_id = we.id and s.deleted_at is null
          and s.completed_at is not null and s.kind <> 'warmup'`;

/** Working sets of finished, live workouts. */
const workingSetsOf = (where: SQL) =>
  sql`from app.workouts w join ${workingExerciseSets} on we.workout_id = w.id and we.deleted_at is null
      where w.deleted_at is null and w.ended_at is not null and ${where}`;

function median(values: readonly number[]): N {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Seconds between consecutive completed sets, breaks left out. */
function restGaps(sets: readonly SetRow[]): number[] {
  const times = sets.map((s) => Date.parse(s.completed_at)).toSorted((a, b) => a - b);
  return times.slice(1).flatMap((t, i) => {
    const gap = (t - times[i]!) / 1000;
    return gap > 0 && gap <= MAX_REST_S ? [gap] : [];
  });
}

const RECORD_VALUE: Record<StrengthRecordKind, (s: SetRow) => N> = {
  max_weight: (s) => (s.weight_kg !== null && s.weight_kg > 0 && s.reps !== null && s.reps > 0 ? s.weight_kg : null),
  est_1rm: (s) => (s.weight_kg !== null && s.reps !== null ? estimateOneRepMax(s.weight_kg, s.reps) : null),
  max_volume_set: (s) => setVolumeKg(asSet(s)) || null,
  max_reps: (s) => (s.reps !== null && s.reps > 0 ? s.reps : null),
};

const asSet = (s: SetRow) => ({ kind: s.kind, weightKg: s.weight_kg, reps: s.reps, completedAt: s.completed_at });

function exerciseContext(
  sets: readonly SetRow[],
  best: BestRow | undefined,
  identify: boolean,
): WorkoutExerciseContext {
  const first = sets[0]!;
  const working = sets.filter((s) => isWorkingSet(asSet(s)));
  const max = (f: (s: SetRow) => N) =>
    working.reduce<N>((m, s) => {
      const v = f(s);
      return v !== null && (m === null || v > m) ? v : m;
    }, null);
  const newRecords =
    best === undefined
      ? []
      : (Object.keys(RECORD_VALUE) as StrengthRecordKind[]).filter((kind) => {
          const value = max(RECORD_VALUE[kind]);
          const previous = best[kind];
          return value !== null && (previous === null || value > previous + 1e-6);
        });
  return {
    ...(identify ? { exerciseId: first.exercise_id } : {}),
    name: first.name,
    equipment: first.equipment,
    primaryMuscles: first.primary_muscles,
    supersetGroup: first.superset_group,
    warmupSets: sets.length - working.length,
    workingSets: working.length,
    sets: working.slice(0, WORKOUT_MAX_SETS).map((s) => ({
      kg: round(s.weight_kg, 1),
      reps: s.reps,
      ...(s.duration_s === null ? {} : { durationS: round(s.duration_s, 0)! }),
      ...(s.rpe === null ? {} : { rpe: s.rpe }),
      ...(s.rir === null ? {} : { rir: s.rir }),
      ...(s.kind === 'drop' || s.kind === 'failure' ? { kind: s.kind } : {}),
    })),
    volumeKg: round(
      working.reduce((sum, s) => sum + setVolumeKg(asSet(s)), 0),
      0,
    )!,
    topWeightKg: round(max(RECORD_VALUE.max_weight), 1),
    bestE1rmKg: round(max(RECORD_VALUE.est_1rm), 1),
    medianRestS: round(median(restGaps(sets)), 0),
    ...(best === undefined ? { firstTime: true as const } : newRecords.length === 0 ? {} : { newRecords }),
  };
}

export interface WorkoutBlocks {
  readonly workout: WorkoutSessionContext;
  readonly progression?: ExerciseProgression[];
}

/**
 * The workout block of a finished workout and its progression. `workout` is its row, `locale` the
 * language of the exercise names. Exercises are in workout order, at most `WORKOUT_MAX_EXERCISES`. `identify` adds
 * their ids and the names of custom exercises.
 */
export async function workoutBlocks(
  tx: Transaction,
  scope: {
    readonly workoutId: string;
    readonly workout: StoredWorkout;
    readonly locale: 'de' | 'en';
    readonly identify?: boolean;
  },
): Promise<WorkoutBlocks> {
  const { workoutId, workout, locale, identify = false } = scope;
  // A custom exercise is named in the one locale it was created with.
  const customName = identify
    ? sql`else (select t.name from app.exercise_translations t where t.exercise_id = e.id order by t.locale limit 1)`
    : sql``;
  const start = sql`${workout.started_at}::timestamptz`;
  const { rows: sets } = await tx.execute<SetRow>(
    sql`select we.id as workout_exercise_id, we.exercise_id,
               case when e.owner_user_id is null then coalesce(tl.name, te.name) ${customName} end as name,
               coalesce(e.equipment, 'other') as equipment, coalesce(e.primary_muscles, '{}') as primary_muscles,
               we.superset_group, s.kind, s.weight_kg, s.reps, s.duration_s, s.rpe, s.rir,
               to_jsonb(s.completed_at) #>> '{}' as completed_at
        from app.workout_exercises we
          join app.workout_sets s on s.workout_exercise_id = we.id and s.deleted_at is null
            and s.completed_at is not null
          left join app.exercises e on e.id = we.exercise_id
          left join app.exercise_translations tl on tl.exercise_id = e.id and tl.locale = ${locale}
          left join app.exercise_translations te on te.exercise_id = e.id and te.locale = 'en'
        where we.workout_id = ${workoutId} and we.deleted_at is null
        order by we.sort_order, we.id, s.sort_order, s.id`,
  );
  const byExercise = new Map<string, SetRow[]>();
  for (const set of sets) {
    const list = byExercise.get(set.workout_exercise_id);
    if (list === undefined) byExercise.set(set.workout_exercise_id, [set]);
    else list.push(set);
  }
  const groups = [...byExercise.values()].slice(0, WORKOUT_MAX_EXERCISES);
  const exerciseIds = [...new Set(groups.map((g) => g.at(0)!.exercise_id))];
  const ids =
    exerciseIds.length === 0
      ? sql`'{}'::uuid[]`
      : sql`array[${sql.join(
          exerciseIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[]`;
  const earlier = sql`w.started_at < ${start} and w.id <> ${workoutId}`;
  const { rows: bests } = await tx.execute<BestRow>(
    sql`select we.exercise_id,
               max(s.weight_kg) filter (where s.weight_kg > 0 and s.reps > 0)::float8 as max_weight,
               max(${e1rm})::float8 as est_1rm,
               max(s.weight_kg * s.reps) filter (where s.weight_kg > 0 and s.reps > 0)::float8 as max_volume_set,
               max(s.reps) filter (where s.reps > 0) as max_reps
        ${workingSetsOf(sql`${earlier} and we.exercise_id = any(${ids})`)} group by we.exercise_id`,
  );
  const { rows: previous } = await tx.execute<{
    exercise_id: string;
    days_ago: number;
    sets: number;
    top: N;
    e1rm: N;
    volume: number;
  }>(
    sql`select e.exercise_id, floor(extract(epoch from (${start} - recent.started_at)) / 86400)::int as days_ago,
               stats.sets, stats.top, stats.e1rm, stats.volume
        from unnest(${ids}) as e(exercise_id)
        cross join lateral (
          select w.id, w.started_at from app.workouts w
          where w.user_id = app.current_user_id() and w.deleted_at is null and w.ended_at is not null and ${earlier}
            and exists (select from ${workingExerciseSets}
                        where we.workout_id = w.id and we.exercise_id = e.exercise_id and we.deleted_at is null)
          order by w.started_at desc, w.id limit ${PROGRESSION_SESSIONS}
        ) recent
        cross join lateral (
          select
                 count(*)::int as sets, max(s.weight_kg) filter (where s.weight_kg > 0 and s.reps > 0)::float8 as top,
                 max(${e1rm})::float8 as e1rm,
                 coalesce(sum(s.weight_kg * s.reps) filter (where s.weight_kg > 0 and s.reps > 0), 0)::float8 as volume
          from ${workingExerciseSets}
          where we.workout_id = recent.id and we.exercise_id = e.exercise_id and we.deleted_at is null
        ) stats
        order by e.exercise_id, recent.started_at desc, recent.id`,
  );

  const exercises = groups.map((g) =>
    exerciseContext(
      g,
      bests.find((b) => b.exercise_id === g[0]!.exercise_id),
      identify,
    ),
  );
  const muscles = new Map<string, { sets: number; volumeKg: number }>();
  for (const exercise of exercises)
    for (const muscle of exercise.primaryMuscles) {
      const m = muscles.get(muscle) ?? { sets: 0, volumeKg: 0 };
      muscles.set(muscle, { sets: m.sets + exercise.workingSets, volumeKg: m.volumeKg + exercise.volumeKg });
    }
  const progression = groups.flatMap((g, exercise) => {
    const rows = previous.filter((p) => p.exercise_id === g[0]!.exercise_id);
    return rows.length === 0
      ? []
      : [
          {
            exercise,
            previous: rows.map((p) => ({
              daysAgo: p.days_ago,
              workingSets: p.sets,
              topWeightKg: round(p.top, 1),
              bestE1rmKg: round(p.e1rm, 1),
              volumeKg: round(p.volume, 0)!,
            })),
          },
        ];
  });
  return {
    workout: {
      durationMin: round(workout.duration_min, 0),
      workingSets: exercises.reduce((sum, e) => sum + e.workingSets, 0),
      volumeKg: exercises.reduce((sum, e) => sum + e.volumeKg, 0),
      rpe: workout.rpe,
      load: round(workout.load, 1),
      avgHeartRate: round(workout.avg_heart_rate, 0),
      maxHeartRate: round(workout.max_heart_rate, 0),
      energyKcal: round(workout.energy_kcal, 0),
      medianRestS: round(median(groups.flatMap(restGaps)), 0),
      muscles: Object.fromEntries(
        [...muscles].toSorted(([a, x], [b, y]) => y.sets - x.sets || (a < b ? -1 : 1)).map(([m, v]) => [m, v]),
      ),
      exercises,
      ...(byExercise.size > groups.length ? { exercisesOmitted: byExercise.size - groups.length } : {}),
    },
    ...(progression.length === 0 ? {} : { progression }),
  };
}
