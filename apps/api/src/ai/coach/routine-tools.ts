// The coach's routine writes (#86 phase 2, ADR-0011): create, change and delete a strength routine (workout template).
// A routine is one synced row with its exercises in it. They need no consent besides the chat's own.
import type { Routine, RoutineExercise, RoutineTargetSet } from '@enduva/contracts';
import * as z from 'zod';

import { routineEntity } from '../../strength/entities.js';
import { resource } from '../../strength/synced-resource.js';
import { changeSummary } from './cards.js';
import { changedRow } from './changes.js';
import { id } from './results.js';
import { routineCard } from './strength-cards.js';
import {
  checkExercises,
  checkRemoved,
  checkRevision,
  existing,
  exerciseList,
  mergeSets,
  removeExercises,
  repsMax,
  revision,
  revisionOf,
  setFields,
} from './strength-input.js';
import { routineView } from './strength-tools.js';
import { type CoachTool, defineTool, type ToolContext, ToolInputError } from './tool.js';
import { createRow, deleteRow, lockRow, replaceRow } from './writes.js';

const exercises = exerciseList(z.object({ ...setFields, repsMax }), {
  restS: z.int().min(0).max(3600).nullable().optional().describe('Rest after each set, in seconds'),
  supersetGroup: z
    .int()
    .min(0)
    .max(100)
    .nullable()
    .optional()
    .describe('Exercises with the same number form a superset'),
});
const name = z.string().trim().min(1).max(100);

/** The new list of exercises, over the `current` one. */
async function exercisesOf(
  ctx: ToolContext,
  input: z.output<typeof exercises>,
  current: readonly RoutineExercise[] = [],
  remove?: readonly number[],
): Promise<RoutineExercise[]> {
  await checkExercises(ctx, input);
  const used = new Set<number>();
  const result = input.map((item) => {
    const base = item.existing === undefined ? undefined : existing(current, item.existing, used, 'exercise');
    const exerciseId = item.exerciseId ?? base?.exerciseId;
    if (exerciseId === undefined || (base === undefined && item.sets === undefined))
      throw new ToolInputError('Each exercise needs `existing`, or `exerciseId` and `sets`');
    const unset = { reps: null, repsMax: null, weightKg: null, durationS: null, distanceM: null, rpe: null };
    return {
      exerciseId,
      supersetGroup: item.supersetGroup === undefined ? (base?.supersetGroup ?? null) : item.supersetGroup,
      restS: item.restS === undefined ? (base?.restS ?? null) : item.restS,
      notes: base?.notes ?? null,
      sets:
        item.sets === undefined && item.removeSets === undefined
          ? base!.sets
          : mergeSets(item.sets, base?.sets ?? [], item.removeSets).map(
              ({ base: set, given }) => ({ ...unset, ...set, ...given }) as RoutineTargetSet,
            ),
    };
  });
  checkRemoved(current, used, remove, 'exercise');
  return result;
}

const createRoutine = defineTool({
  name: 'create_routine',
  description:
    'Saves a new strength routine: exercises from find_exercises in order, each with rest and target sets (reps or reps–repsMax, and a weight if the user’s training supports one).',
  input: z.object({ name, exercises }),
  run: async (ctx, input) => {
    const row = await createRow(ctx, routineEntity, {
      name: input.name,
      exercises: await exercisesOf(ctx, input.exercises),
    });
    const card = await routineCard(ctx, 'created', resource<Routine>(routineEntity, row));
    ctx.change({ card, rows: [changedRow('routine', row)] });
    return changeSummary(card);
  },
});

const updateRoutine = defineTool({
  name: 'update_routine',
  description:
    'Changes a routine: its name, or its exercises, their order, rest and target sets. For the exercises, read it with get_routine first and give the complete list with its `revision`: every exercise and set it has now stays by its index (`existing`, with the fields to change), or is named in removeExercises or removeSets.',
  input: z.object({ id, name: name.optional(), exercises: exercises.optional(), removeExercises, revision }),
  run: async (ctx, input) => {
    // Removals refer to the list of exercises that stay, as in update_workout (#632).
    if (input.exercises === undefined && input.removeExercises !== undefined)
      throw new ToolInputError('Give the list of exercises that stay');
    if (input.name === undefined && input.exercises === undefined) throw new ToolInputError('Nothing to change');
    const before = await lockRow(ctx, routineEntity, input.id);
    if (input.exercises !== undefined) checkRevision(input.revision, revisionOf([before]));
    const { id: _id, version: _version, ...routine } = resource<Routine>(routineEntity, before);
    if (input.exercises !== undefined && (await routineView(ctx, routine.exercises)).truncated)
      throw new ToolInputError('This routine is too long to change its exercises here; the user can do it in the app');
    const row = await replaceRow(ctx, routineEntity, input.id, {
      ...routine,
      name: input.name ?? routine.name,
      exercises:
        input.exercises === undefined
          ? routine.exercises
          : await exercisesOf(ctx, input.exercises, routine.exercises, input.removeExercises),
    });
    const card = await routineCard(ctx, 'updated', resource<Routine>(routineEntity, row));
    ctx.change({ card, rows: [changedRow('routine', row, before)] });
    return changeSummary(card);
  },
});

const deleteRoutine = defineTool({
  name: 'delete_routine',
  description: 'Deletes a routine; the workouts done with it stay. Only when the user asks for it.',
  input: z.object({ id }),
  run: async (ctx, input) => {
    const before = await lockRow(ctx, routineEntity, input.id);
    const card = await routineCard(ctx, 'deleted', resource<Routine>(routineEntity, before));
    const row = await deleteRow(ctx, routineEntity, input.id);
    ctx.change({ card, rows: [changedRow('routine', row, before)] });
    return changeSummary(card);
  },
});

export const ROUTINE_TOOLS: readonly CoachTool[] = [createRoutine, updateRoutine, deleteRoutine];
