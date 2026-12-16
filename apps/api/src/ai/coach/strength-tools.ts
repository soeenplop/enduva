// The coach's strength reads (#629, ADR-0011): the user's finished workouts, exercises and their progress, and their
// routines (the writes are in workout-tools.ts and routine-tools.ts). They need no consent besides the chat's own, but a workout's energy is active energy, so it
// needs `ai_nutrition`. Titles and the names of custom exercises are sent,
// so the user recognises them; never notes, start times, devices or sources (docs/privacy/ai-data-flows.md).
import type { Exercise, Routine, RoutineExercise } from '@enduva/contracts';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { exerciseNames, nameContains, selectExercises } from '../../exercises/read.js';
import { routineEntity } from '../../strength/entities.js';
import { readExerciseProgress } from '../../strength/exercise-progress.js';
import { listLive, resource } from '../../strength/synced-resource.js';
import { round } from '../context/round.js';
import { workoutVolumes } from '../context/strength.js';
import { STORED_WORKOUT_COLUMNS, STORED_WORKOUT_JOIN, type StoredWorkout, workoutBlocks } from '../context/workout.js';
import { bounded, date, id, withoutNulls } from './results.js';
import { revisionOf } from './strength-input.js';
import { type CoachTool, defineTool, type ToolContext, ToolInputError } from './tool.js';
import { editableWorkout, loadWorkout } from './workout-tree.js';

export const WORKOUT_RESULTS = 30;
export const PROGRESS_SESSIONS = 20;
const OTHER_MATCHES = 8;
export const ROUTINE_RESULTS = 50;
/** Names in one lookup, and matches per name. */
const FIND_NAMES = 12;
const FIND_MATCHES = 5;

const localDay = sql`app.local_date(w.started_at, w.time_zone)`;

const listWorkouts = defineTool({
  name: 'list_workouts',
  description:
    'The user’s finished strength workouts, newest first: id, date, title, duration in minutes, working sets, volume in kg (weight × reps), working sets per primary muscle group, session RPE, load on the user’s load scale (TRIMP^exp unless get_overview’s trainingLoad.scale says TSS) and the routine it came from. For the latest workout, leave out the dates. Give the id to get_workout.',
  input: z.object({ from: date.optional(), to: date.optional() }),
  run: async (ctx, input) => {
    const { rows } = await ctx.tx.execute<
      StoredWorkout & { id: string; title: string; routine_id: string | null; local_date: string } & Record<
          string,
          unknown
        >
    >(
      sql`select w.id, w.title, w.routine_id, ${STORED_WORKOUT_COLUMNS}
          from app.workouts w ${STORED_WORKOUT_JOIN}
          where w.user_id = app.current_user_id() and w.deleted_at is null and w.ended_at is not null
            ${input.from === undefined ? sql`` : sql`and ${localDay} >= ${input.from}::date`}
            ${input.to === undefined ? sql`` : sql`and ${localDay} <= ${input.to}::date`}
          order by w.started_at desc, w.id desc limit ${WORKOUT_RESULTS + 1}`,
    );
    if (rows.length === 0) return { workouts: [], truncated: false };
    const volumes = await workoutVolumes(
      ctx.tx,
      rows.map((row) => row.id),
    );
    const { items, truncated } = bounded(
      rows.map((row) => ({
        id: row.id,
        date: row.local_date,
        title: row.title,
        durationMin: round(row.duration_min, 0),
        ...volumes.get(row.id)!,
        rpe: row.rpe,
        load: round(row.load, 1),
        routineId: row.routine_id,
      })),
      WORKOUT_RESULTS,
    );
    return { workouts: items, truncated };
  },
});

const getWorkout = defineTool({
  name: 'get_workout',
  description:
    'One strength workout with its exercises: the working sets (kg, reps, seconds, RPE, reps in reserve), volume, top weight and estimated 1RM in kg, rest in seconds, the records it beat (newRecords), and the latest earlier workouts with the same exercise (previous; daysAgo counts back from this workout). With forUpdate, instead just its exercises and every set, also warm-ups, with the indexes and the `revision` update_workout takes.',
  input: z.object({ id, forUpdate: z.boolean().optional().describe('Before changing its exercises or sets') }),
  run: async (ctx, input) => {
    if (input.forUpdate === true) {
      const tree = await loadWorkout(ctx, input.id);
      const { title, rpe } = tree.workout.data;
      return { id: input.id, date: tree.date, title, rpe, ...(await editableWorkout(ctx, tree)) };
    }
    const { rows } = await ctx.tx.execute<
      StoredWorkout & { title: string; routine_id: string | null; local_date: string } & Record<string, unknown>
    >(
      sql`select w.title, w.routine_id, ${STORED_WORKOUT_COLUMNS} from app.workouts w ${STORED_WORKOUT_JOIN}
          where w.id = ${input.id} and w.deleted_at is null and w.ended_at is not null`,
    );
    const row = rows[0];
    if (row === undefined) throw new ToolInputError('No such finished workout');
    const {
      workout: { energyKcal, ...workout },
      progression = [],
    } = await workoutBlocks(ctx.tx, {
      workoutId: input.id,
      workout: row,
      locale: ctx.locale,
      identify: true,
    });
    return {
      id: input.id,
      date: row.local_date,
      title: row.title,
      routineId: row.routine_id,
      ...workout,
      ...(ctx.nutrition ? { energyKcal } : {}),
      exercises: workout.exercises.map((exercise, index) => ({
        ...exercise,
        previous: progression.find((p) => p.exercise === index)?.previous ?? [],
      })),
      truncated: workout.exercisesOmitted !== undefined || workout.exercises.some((e) => e.sets.length < e.workingSets),
    };
  },
});

type ExerciseMatch = { row: Exercise; workouts: number };

/**
 * The exercises whose name or alias, in any language, contains every word of `name`; with `close`, any of its words,
 * most matching words first. The user's own training decides among them: trained ones first, then an exact name, one
 * with a word that starts like `name` (so "Bankdrücken" comes before "Schrägbankdrücken") and the most trained.
 */
async function matchingExercises(
  ctx: ToolContext,
  name: string,
  limit: number,
  close = false,
): Promise<ExerciseMatch[]> {
  const words = name.split(/\s+/).filter((word) => word.length > (close ? 2 : 0));
  if (words.length === 0) return [];
  const matched = words.map(
    (word) => sql`bool_or(strpos(lower(t.name || ' ' || array_to_string(t.aliases, ' ')), lower(${word})) > 0)::int`,
  );
  const { rows } = await ctx.tx.execute<ExerciseMatch>(
    sql`select x.row, trained.workouts
        from (${selectExercises(sql`${ctx.locale}::text`)}
              where ${sql.join(words.map(nameContains), close ? sql` or ` : sql` and `)}) x
        cross join lateral (
          select count(distinct w.id)::int as workouts from app.workout_exercises we
            join app.workouts w on w.id = we.workout_id and w.deleted_at is null and w.ended_at is not null
          where we.exercise_id = (x.row->>'id')::uuid and we.deleted_at is null
        ) trained
        cross join lateral (
          select bool_or(lower(t.name) = lower(${name})) as exact,
                 bool_or(strpos(' ' || lower(t.name), ' ' || lower(${name})) > 0) as word,
                 ${sql.join(matched, sql` + `)} as matched
          from app.exercise_translations t where t.exercise_id = (x.row->>'id')::uuid
        ) fit
        order by ${close ? sql`fit.matched desc,` : sql``} trained.workouts > 0 desc, fit.exact desc, fit.word desc,
                 trained.workouts desc, length(x.row->>'name'), x.row->>'id'
        limit ${limit}`,
  );
  return rows;
}

const findExercises = defineTool({
  name: 'find_exercises',
  description:
    'Finds exercises for a workout or routine by name, in German or English, in the library and the user’s custom exercises; look up all you need in one call. Per name the best matches first: exerciseId, name, equipment, primary muscles and the number of workouts the user did it in. `close`: no exercise has all the words, these have some; pick a fitting one and tell the user, or ask.',
  input: z.object({
    names: z
      .array(z.string().trim().min(1).max(100))
      .min(1)
      .max(FIND_NAMES)
      .describe('E.g. “Bankdrücken”, “Kniebeuge Langhantel”, “lat pulldown”'),
  }),
  run: async (ctx, input) => {
    const results: object[] = [];
    for (const name of input.names) {
      const exact = await matchingExercises(ctx, name, FIND_MATCHES);
      const matches = exact.length > 0 ? exact : await matchingExercises(ctx, name, FIND_MATCHES, true);
      results.push({
        name,
        ...(exact.length === 0 && matches.length > 0 ? { close: true } : {}),
        matches: matches.map(({ row, workouts }) => ({
          exerciseId: row.id,
          name: row.name,
          equipment: row.equipment,
          primaryMuscles: row.primaryMuscles,
          ...(row.custom ? { custom: true } : {}),
          workouts,
        })),
      });
    }
    const { items, truncated } = bounded(results, FIND_NAMES);
    return { results: items, truncated };
  },
});

const getExerciseProgress = defineTool({
  name: 'get_exercise_progress',
  description:
    'The user’s history of one exercise, found by its name in German or English or by exerciseId: per workout, newest first, the best estimated 1RM, top weight and volume in kg and the most reps, and the all-time records (max_weight, est_1rm and max_volume_set in kg, max_reps in reps). If several exercises match, it is the one the user trains; `otherMatches` lists the rest with the number of workouts.',
  input: z.object({
    name: z.string().trim().min(1).max(100).optional().describe('E.g. “Bankdrücken” or “bench press”'),
    exerciseId: id.optional().describe('From another tool, instead of the name'),
  }),
  run: async (ctx, input) => {
    let exercise: { id: string; name: string | null };
    let others: ExerciseMatch[] = [];
    if (input.exerciseId !== undefined) {
      const name = (await exerciseNames(ctx.tx, [input.exerciseId], ctx.locale)).get(input.exerciseId);
      if (name === undefined) throw new ToolInputError('No such exercise');
      exercise = { id: input.exerciseId, name };
    } else if (input.name !== undefined) {
      const [best, ...rest] = await matchingExercises(ctx, input.name, OTHER_MATCHES + 2);
      if (best === undefined) throw new ToolInputError('No exercise matches this name; try fewer or other words');
      exercise = best.row;
      others = rest;
    } else throw new ToolInputError('Give a name or an exerciseId');

    const progress = await readExerciseProgress(ctx.tx, exercise.id);
    const newest = progress.sessions.toReversed();
    const shown = [...newest.slice(0, PROGRESS_SESSIONS), ...progress.records].map((s) => s.workoutId);
    const { rows: days } = await ctx.tx.execute<{ id: string; date: string }>(
      sql`select w.id, ${localDay}::text as date from app.workouts w
          where w.id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(shown)}::jsonb))`,
    );
    const dateOf = (workoutId: string) => days.find((d) => d.id === workoutId)?.date;
    const sessions = bounded(
      newest.map((s) => ({
        workoutId: s.workoutId,
        date: dateOf(s.workoutId),
        bestE1rmKg: round(s.estOneRepMaxKg, 1),
        topWeightKg: round(s.maxWeightKg, 1),
        volumeKg: round(s.volumeKg, 0),
        maxReps: s.maxReps,
      })),
      PROGRESS_SESSIONS,
    );
    const otherMatches = bounded(
      others.map(({ row, workouts }) => ({ exerciseId: row.id, name: row.name, workouts })),
      OTHER_MATCHES,
    );
    return {
      exerciseId: exercise.id,
      name: exercise.name,
      workoutsTotal: progress.sessions.length,
      workouts: sessions.items,
      records: progress.records.map((r) => ({
        kind: r.kind,
        value: round(r.value, 1),
        date: dateOf(r.workoutId),
        workoutId: r.workoutId,
      })),
      otherMatches: otherMatches.items,
      truncated: sessions.truncated || otherMatches.truncated,
    };
  },
});

const routines = async (ctx: ToolContext) =>
  (await listLive(ctx.tx, routineEntity, sql`t.sort_order, t.name`)).map((row) =>
    resource<Routine>(routineEntity, row),
  );

const listRoutines = defineTool({
  name: 'list_routines',
  description:
    'The user’s strength routines (workout templates) with their number of exercises and sets. Give the id to get_routine.',
  input: z.object({}),
  run: async (ctx) => {
    const { items, truncated } = bounded(
      (await routines(ctx)).map((r) => ({
        id: r.id,
        name: r.name,
        exercises: r.exercises.length,
        sets: r.exercises.reduce((sum, e) => sum + e.sets.length, 0),
      })),
      ROUTINE_RESULTS,
    );
    return { routines: items, truncated };
  },
});

/** A routine's exercises and target sets with the indexes a change names them by. Never notes. */
export async function routineView(ctx: ToolContext, exercises: readonly RoutineExercise[]) {
  const names = await exerciseNames(
    ctx.tx,
    exercises.map((e) => e.exerciseId),
    ctx.locale,
  );
  const { items, truncated } = bounded(
    exercises.map((e, index) => ({
      index,
      exerciseId: e.exerciseId,
      name: names.get(e.exerciseId) ?? null,
      supersetGroup: e.supersetGroup,
      restS: e.restS,
      sets: e.sets.map((set, i) => ({ index: i, ...withoutNulls(set) })),
    })),
    exercises.length,
  );
  return { exercises: items, truncated };
}

const getRoutine = defineTool({
  name: 'get_routine',
  description:
    'One routine with its exercises in order: rest in seconds (restS) and the target sets (reps or reps–repsMax, weightKg, durationS, distanceM, RPE; a field that isn’t set is left out), with the indexes and the `revision` update_routine takes. A null name is a deleted exercise.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const routine = (await routines(ctx)).find((r) => r.id === input.id);
    if (routine === undefined) throw new ToolInputError('No such routine');
    return {
      id: routine.id,
      name: routine.name,
      revision: revisionOf([routine]),
      ...(await routineView(ctx, routine.exercises)),
    };
  },
});

export const STRENGTH_TOOLS: readonly CoachTool[] = [
  listWorkouts,
  getWorkout,
  findExercises,
  getExerciseProgress,
  listRoutines,
  getRoutine,
];
