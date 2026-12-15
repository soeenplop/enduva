// The coach's workout writes (#86 phase 2, ADR-0011): log a finished strength workout the user describes, correct and
// delete one. A workout is three synced entities (workout, workout_exercise, workout_set), written like a device's sync
// push does; each row touched is in the change, so the undo restores the workout as a whole. A workout that is
// still running is never touched. They need no consent besides the chat's own.
import type { WorkoutData, WorkoutExerciseData, WorkoutSetData } from '@enduva/contracts';
import { sql } from 'drizzle-orm';
import * as z from 'zod';

import { afterWorkoutWrite, workoutEntity, workoutExerciseEntity, workoutSetEntity } from '../../strength/entities.js';
import type { SyncEntity, SyncRow } from '../../sync/entity.js';
import { changeSummary } from './cards.js';
import { changedRow } from './changes.js';
import { date, id } from './results.js';
import { workoutCard } from './strength-cards.js';
import {
  checkExercises,
  checkRemoved,
  checkRevision,
  existing,
  exerciseList,
  mergeSets,
  removeExercises,
  revision,
  rir,
  setFields,
} from './strength-input.js';
import {
  type ChangedEntity,
  type ChangedRow,
  type CoachTool,
  defineTool,
  type ToolContext,
  ToolInputError,
} from './tool.js';
import { durationMin, instants, iso, rpe, startTime, timesOf } from './times.js';
import { editableWorkout, type ExerciseNode, loadWorkout, type Node, treeRevision } from './workout-tree.js';
import { createRow, deleteRow, replaceRow, settle } from './writes.js';

/** Without a duration from the user: minutes per set. */
const MINUTES_PER_SET = 3;

const WorkoutSetInput = z.object({ ...setFields, rir });
const exercises = exerciseList(WorkoutSetInput, {});
const title = z.string().trim().min(1).max(200);
const ENTITIES = {
  workout: workoutEntity,
  workout_exercise: workoutExerciseEntity,
  workout_set: workoutSetEntity,
} as const satisfies Partial<Record<ChangedEntity, SyncEntity>>;

/** Writes rows of a workout and collects them for the change; a row that stays as it is isn't written. */
function recorder(ctx: ToolContext) {
  const rows: ChangedRow[] = [];
  return {
    rows,
    async create(entity: keyof typeof ENTITIES, data: object): Promise<SyncRow> {
      const row = await createRow(ctx, ENTITIES[entity], data);
      rows.push(changedRow(entity, row));
      return row;
    },
    async replace<T extends object>(entity: keyof typeof ENTITIES, { row, data }: Node<T>, next: T): Promise<SyncRow> {
      if (JSON.stringify({ ...data, ...next }) === JSON.stringify(data)) return row;
      const after = await replaceRow(ctx, ENTITIES[entity], row.id, next);
      rows.push(changedRow(entity, after, row));
      return after;
    },
    async remove(entity: keyof typeof ENTITIES, { row }: Node<unknown>): Promise<SyncRow> {
      const after = await deleteRow(ctx, ENTITIES[entity], row.id);
      rows.push(changedRow(entity, after, row));
      return after;
    },
  };
}
type Recorder = ReturnType<typeof recorder>;

/**
 * Writes the new list of exercises over `current`: kept ones changed in place, the others added or removed. New sets
 * count as done at the workout's end; the kept ones' completion times, which date the records, move by `shift` ms.
 */
async function writeExercises(
  ctx: ToolContext,
  record: Recorder,
  workout: { readonly id: string; readonly endedAt: string; readonly shift: number },
  input: z.output<typeof exercises>,
  current: readonly ExerciseNode[] = [],
  remove?: readonly number[],
): Promise<void> {
  await checkExercises(ctx, input);
  const moved = (completedAt: string | null) =>
    completedAt === null || workout.shift === 0 ? completedAt : iso(Date.parse(completedAt) + workout.shift);
  const used = new Set<number>();
  for (const [sortOrder, item] of input.entries()) {
    const base = item.existing === undefined ? undefined : existing(current, item.existing, used, 'exercise');
    let row: SyncRow;
    if (base !== undefined) {
      const next: WorkoutExerciseData = {
        ...base.data,
        exerciseId: item.exerciseId ?? base.data.exerciseId,
        sortOrder,
      };
      row = await record.replace('workout_exercise', base, next);
    } else if (item.exerciseId !== undefined && item.sets !== undefined)
      row = await record.create('workout_exercise', { workoutId: workout.id, exerciseId: item.exerciseId, sortOrder });
    else throw new ToolInputError('Each exercise needs `existing`, or `exerciseId` and `sets`');

    const before = base?.sets ?? [];
    // An exercise logged without sets stays one; removing a set it doesn't have is refused by mergeSets (#632).
    const keepsNoSets = before.length === 0 && item.sets === undefined && (item.removeSets ?? []).length === 0;
    const sets = keepsNoSets ? [] : mergeSets(item.sets, before, item.removeSets);
    for (const [order, { base: set, given }] of sets.entries()) {
      if (set === undefined)
        await record.create('workout_set', {
          ...given,
          workoutExerciseId: row.id,
          sortOrder: order,
          completedAt: workout.endedAt,
        });
      else
        await record.replace<WorkoutSetData>('workout_set', set, {
          ...set.data,
          ...given,
          sortOrder: order,
          completedAt: moved(set.data.completedAt),
        });
    }
    for (const set of before) if (!sets.some((s) => s.base === set)) await record.remove('workout_set', set);
  }
  checkRemoved(current, used, remove, 'exercise');
  for (const [index, exercise] of current.entries()) if (!used.has(index)) await removeExercise(record, exercise);
}

async function removeExercise(record: Recorder, exercise: ExerciseNode): Promise<void> {
  for (const set of exercise.sets) await record.remove('workout_set', set);
  await record.remove('workout_exercise', exercise);
}

/** The effects of a written workout (`settle`). */
const settleWorkout = (ctx: ToolContext, row: SyncRow, rows: readonly ChangedRow[]) =>
  settle(ctx, 'workout', rows, () => afterWorkoutWrite(ctx.tx, row, ctx.quota));

const logWorkout = defineTool({
  name: 'log_workout',
  description:
    'Logs a finished strength workout the user describes, e.g. “yesterday 3×8 bench press with 80 kg”. Without a start time or duration they are estimated (`assumed` in the result). Not for planning a workout: use create_routine for that.',
  input: z.object({
    title: title.describe('Short, in the user’s language, e.g. “Oberkörper” or the exercise'),
    date: date.describe('The day of the workout, YYYY-MM-DD; today or earlier'),
    startTime: startTime.optional(),
    durationMin: durationMin.optional(),
    rpe: rpe.optional(),
    routineId: id.optional().describe('The routine from list_routines it followed, if any'),
    exercises,
  }),
  run: async (ctx, input) => {
    if (input.exercises.some((e) => e.existing !== undefined || e.sets?.some((s) => s.existing !== undefined)))
      throw new ToolInputError('A new workout has no `existing` exercises or sets');
    if (input.routineId !== undefined) {
      const { rows } = await ctx.tx.execute(
        sql`select from app.routines where id = ${input.routineId} and deleted_at is null`,
      );
      if (rows.length === 0) throw new ToolInputError('No such routine');
    }
    const count = input.exercises.reduce((sum, e) => sum + (e.sets ?? []).reduce((n, s) => n + (s.count ?? 1), 0), 0);
    const times = await timesOf(ctx, input, Math.min(180, Math.max(10, count * MINUTES_PER_SET)));
    const record = recorder(ctx);
    const data: WorkoutData = {
      routineId: input.routineId ?? null,
      title: input.title,
      ...times,
      timeZone: ctx.timeZone,
      notes: null,
      // Like one logged on the web: no device recorded it, so none saves it to Apple Health.
      source: 'web',
      recordingMode: 'none',
      healthkitSaveOwner: 'none',
      healthkitStatus: null,
      healthkitWorkoutUuid: null,
      avgHeartRate: null,
      maxHeartRate: null,
      energyKcal: null,
      rpe: input.rpe ?? null,
    };
    const row = await record.create('workout', data);
    await writeExercises(ctx, record, { id: row.id, endedAt: times.endedAt, shift: 0 }, input.exercises);
    const rows = await settleWorkout(ctx, row, record.rows);
    const card = await workoutCard(ctx, 'created', row.id);
    ctx.change({ card, rows });
    const assumed = (['startTime', 'durationMin'] as const).filter((field) => input[field] === undefined);
    return { ...changeSummary(card), assumed };
  },
});

const updateWorkout = defineTool({
  name: 'update_workout',
  description:
    'Corrects a finished workout: its title, day, start time, duration, session RPE, or its exercises and sets. For the exercises, read it with get_workout and forUpdate first and give the complete list with its `revision`: every exercise and set it has now stays by its index (`existing`, with the fields to change), or is named in removeExercises or removeSets. To correct one set, change it by its index; never write it as a new one.',
  input: z.object({
    id,
    title: title.optional(),
    date: date.optional(),
    startTime: startTime.optional(),
    durationMin: durationMin.optional(),
    rpe: rpe.nullable().optional(),
    exercises: exercises.optional(),
    removeExercises,
    revision,
  }),
  run: async (ctx, input) => {
    await ctx.tx.execute(sql`select app.sync_begin()`);
    const tree = await loadWorkout(ctx, input.id);
    if (input.exercises !== undefined) checkRevision(input.revision, treeRevision(tree));
    else if (input.removeExercises !== undefined) throw new ToolInputError('Give the list of exercises that stay');
    const { data } = tree.workout;
    const record = recorder(ctx);

    const startedAt = Date.parse(data.startedAt);
    let shift = 0;
    if (input.date !== undefined || input.startTime !== undefined) {
      const { at, now } = await instants(ctx, input.date ?? tree.date, input.startTime ?? tree.time, data.timeZone);
      if (at > now) throw new ToolInputError('The start is in the future');
      // The stored start may have fractions of a second the local time lacks.
      shift = Math.abs(at - startedAt) < 1000 ? 0 : at - startedAt;
    }
    const duration =
      input.durationMin === undefined ? Date.parse(data.endedAt!) - startedAt : input.durationMin * 60_000;
    const row = await record.replace('workout', tree.workout, {
      ...data,
      title: input.title ?? data.title,
      rpe: input.rpe === undefined ? data.rpe : input.rpe,
      ...(shift === 0 ? {} : { startedAt: iso(startedAt + shift) }),
      ...(shift === 0 && input.durationMin === undefined ? {} : { endedAt: iso(startedAt + shift + duration) }),
    });

    if (input.exercises !== undefined && (await editableWorkout(ctx, tree)).truncated)
      throw new ToolInputError('This workout is too long to change its exercises here; the user can do it in the app');
    if (input.exercises !== undefined || shift !== 0)
      await writeExercises(
        ctx,
        record,
        { id: input.id, endedAt: iso(startedAt + shift + duration), shift },
        input.exercises ?? tree.exercises.map((_, index) => ({ existing: index })),
        tree.exercises,
        input.removeExercises,
      );
    if (record.rows.length === 0) throw new ToolInputError('Nothing to change');
    const rows = row === tree.workout.row ? record.rows : await settleWorkout(ctx, row, record.rows);
    const card = await workoutCard(ctx, 'updated', input.id);
    ctx.change({ card, rows });
    return changeSummary(card);
  },
});

const deleteWorkout = defineTool({
  name: 'delete_workout',
  description: 'Deletes a finished strength workout with its exercises and sets. Only when the user asks for it.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    await ctx.tx.execute(sql`select app.sync_begin()`);
    const tree = await loadWorkout(ctx, input.id);
    const card = await workoutCard(ctx, 'deleted', input.id);
    const record = recorder(ctx);
    for (const exercise of tree.exercises) await removeExercise(record, exercise);
    const row = await record.remove('workout', tree.workout);
    ctx.change({ card, rows: await settleWorkout(ctx, row, record.rows) });
    return changeSummary(card);
  },
});

export const WORKOUT_TOOLS: readonly CoachTool[] = [logWorkout, updateWorkout, deleteWorkout];
