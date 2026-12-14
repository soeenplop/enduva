// A finished workout with its live exercises and sets, as the coach's tools read and change it (#86 phase 2).
import type { WorkoutData, WorkoutExerciseData, WorkoutSetData } from '@enduva/contracts';
import { sql } from 'drizzle-orm';

import { exerciseNames } from '../../exercises/read.js';
import { workoutEntity, workoutExerciseEntity, workoutSetEntity } from '../../strength/entities.js';
import { resource } from '../../strength/synced-resource.js';
import type { SyncEntity, SyncRow } from '../../sync/entity.js';
import { bounded, withoutNulls } from './results.js';
import { revisionOf } from './strength-input.js';
import { type ToolContext, ToolInputError } from './tool.js';

/** A row and its payload. */
export interface Node<T> {
  readonly row: SyncRow;
  readonly data: T;
}
export interface ExerciseNode extends Node<WorkoutExerciseData> {
  readonly sets: readonly Node<WorkoutSetData>[];
}
export interface WorkoutTree {
  readonly workout: Node<WorkoutData>;
  /** The local day it started, and the local time `HH:MM:SS`. */
  readonly date: string;
  readonly time: string;
  readonly exercises: readonly ExerciseNode[];
}

function node<T>(entity: SyncEntity, row: SyncRow): Node<T> {
  const { id: _id, version: _version, ...data } = resource<Record<string, unknown>>(entity, row);
  return { row, data: data as T };
}

/** The workout, in order; an input error if there is none, or it is still running. */
export async function loadWorkout(ctx: ToolContext, id: string): Promise<WorkoutTree> {
  const { rows } = await ctx.tx.execute<{ row: SyncRow; date: string; time: string }>(
    sql`select to_jsonb(w) as row, app.local_date(w.started_at, w.time_zone)::text as date,
               to_char(w.started_at at time zone w.time_zone, 'HH24:MI:SS') as time
        from app.workouts w where w.id = ${id} and w.deleted_at is null and w.ended_at is not null`,
  );
  const found = rows[0];
  if (found === undefined) throw new ToolInputError('No such finished workout');
  const { rows: exercises } = await ctx.tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(e) as row from app.workout_exercises e
        where e.workout_id = ${id} and e.deleted_at is null order by e.sort_order, e.id`,
  );
  const { rows: sets } = await ctx.tx.execute<{ row: SyncRow }>(
    sql`select to_jsonb(s) as row from app.workout_sets s
          join app.workout_exercises e on e.id = s.workout_exercise_id and e.deleted_at is null
        where e.workout_id = ${id} and s.deleted_at is null order by s.sort_order, s.id`,
  );
  return {
    workout: node(workoutEntity, found.row),
    date: found.date,
    time: found.time,
    exercises: exercises.map(({ row }) => ({
      ...node<WorkoutExerciseData>(workoutExerciseEntity, row),
      sets: sets
        .filter((s) => s.row['workout_exercise_id'] === row.id)
        .map((s) => node<WorkoutSetData>(workoutSetEntity, s.row)),
    })),
  };
}

/** The state of the exercises and sets, which the indexes refer to. */
export const treeRevision = (tree: WorkoutTree) =>
  revisionOf(tree.exercises.flatMap((e) => [e.row, ...e.sets.map((s) => s.row)]));

/** The exercises and all their sets with the indexes a change names them by. Never notes or times. */
export async function editableWorkout(ctx: ToolContext, tree: WorkoutTree) {
  const names = await exerciseNames(
    ctx.tx,
    tree.exercises.map((e) => e.data.exerciseId),
    ctx.locale,
  );
  const { items, truncated } = bounded(
    tree.exercises.map((e, index) => ({
      index,
      exerciseId: e.data.exerciseId,
      name: names.get(e.data.exerciseId) ?? null,
      sets: e.sets.map(({ data: { workoutExerciseId: _parent, sortOrder: _order, completedAt, ...set } }, i) => ({
        index: i,
        ...withoutNulls(set),
        ...(completedAt === null ? { done: false } : {}),
      })),
    })),
    tree.exercises.length,
  );
  return { revision: treeRevision(tree), exercises: items, truncated };
}
