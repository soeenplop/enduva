// What the routine and workout tools share (#86 phase 2, ADR-0011): the exercises and sets as the model gives them.
// A change of the exercises is the complete new list. Entries that are there already are named by their index
// (`existing`) and keep everything the model doesn't give, also what it never sees (notes, completion times), like the
// ingredients of a recipe. Removing one is explicit: an entry that is neither kept nor named for removal refuses the
// call, so a list written anew can't silently replace rows. `revision` ties the indexes to what the model read.
import type { WorkoutSetKind } from '@enduva/contracts';
import { workoutSetKinds } from '@enduva/contracts';
import { createHash } from 'node:crypto';
import * as z from 'zod';

import { exerciseNames } from '../../exercises/read.js';
import { type ToolContext, ToolInputError } from './tool.js';

const MAX_EXERCISES = 30;
const MAX_SETS = 20;

const removals = (what: string) =>
  z
    .array(z.int().min(0))
    .max(200)
    .optional()
    .describe(`Indexes of the ${what} to remove; each one it has now is either kept by \`existing\` or named here`);
export const removeExercises = removals('exercises');
export const revision = z.string().max(64).optional().describe('From the read that gave the indexes');

const value = (max: number) => z.number().min(0).max(max).nullable().optional();
const reps = z.int().min(0).max(1000).nullable().optional();

/** The fields of a set, for a workout's and a routine's. Absent: unset, or for an `existing` one as it is. */
export const setFields = {
  existing: z
    .int()
    .min(0)
    .optional()
    .describe('Index of a set the exercise has now, to keep it; other fields change it'),
  count: z.int().min(1).max(MAX_SETS).optional().describe('Adds this many equal sets, e.g. 3 for 3×8; default 1'),
  kind: z.enum(workoutSetKinds).optional().describe('Default normal'),
  reps,
  weightKg: value(1000).describe('In kg; for assisted exercises the assistance'),
  durationS: value(86_400),
  distanceM: value(1e6),
  rpe: z.number().min(1).max(10).multipleOf(0.5).nullable().optional(),
};
export const repsMax = reps.describe('Upper end of a rep range from `reps`');
export const rir = z.int().min(0).max(20).nullable().optional().describe('Reps in reserve');

/** An exercise of the list, with the tool's own fields and sets. */
export const exerciseList = <S extends z.ZodType, F extends z.ZodRawShape>(set: S, fields: F) =>
  z
    .array(
      z.object({
        existing: z.int().min(0).optional().describe('Index of an exercise it has now, to keep it'),
        exerciseId: z
          .uuid()
          .optional()
          .describe('From find_exercises; for a new one, or to swap the exercise of an `existing` one'),
        ...fields,
        sets: z
          .array(set)
          .min(1)
          .max(MAX_SETS)
          .optional()
          .describe('The complete new list of sets, in order; leave it out to keep those of an `existing` exercise'),
        removeSets: removals('sets'),
      }),
    )
    .min(1)
    .max(MAX_EXERCISES)
    .describe('The complete list of exercises, in order');

interface SetInput {
  readonly existing?: number | undefined;
  readonly count?: number | undefined;
  readonly kind?: WorkoutSetKind | undefined;
  readonly [field: string]: unknown;
}

/** One entry of the new list: the current one it keeps, if any, and the fields the model gave. */
export interface Merged<T> {
  readonly base: T | undefined;
  readonly given: Record<string, unknown>;
}

/** The entry at `index` of `current`, at most once. */
export function existing<T>(current: readonly T[], index: number, used: Set<number>, what: string): T {
  const entry = current[index];
  if (entry === undefined) throw new ToolInputError(`No ${what} at index ${index}`);
  if (used.has(index)) throw new ToolInputError(`The ${what} at index ${index} is given twice`);
  used.add(index);
  return entry;
}

/** Refuses a list that leaves out a current entry without naming it in `remove`, or names one it keeps. */
export function checkRemoved(
  current: readonly unknown[],
  used: ReadonlySet<number>,
  remove: readonly number[] = [],
  what: 'exercise' | 'set',
): void {
  const field = what === 'set' ? 'removeSets' : 'removeExercises';
  for (const index of remove) {
    if (index >= current.length) throw new ToolInputError(`No ${what} at index ${index}`);
    if (used.has(index)) throw new ToolInputError(`The ${what} at index ${index} is both kept and in ${field}`);
  }
  const lost = current.findIndex((_, index) => !used.has(index) && !remove.includes(index));
  if (lost >= 0)
    throw new ToolInputError(
      `The ${what} at index ${lost} is missing: keep it with \`existing: ${lost}\` (other fields change it), or name it in ${field} if the user wants it gone`,
    );
}

/** The state the indexes of a workout's or routine's exercises refer to. */
export const revisionOf = (rows: readonly { readonly id: string; readonly version: number }[]) =>
  createHash('sha256')
    .update(rows.map((row) => `${row.id}:${row.version}`).join(','))
    .digest('hex')
    .slice(0, 12);

/** Refuses indexes of another state than the current one: a device may have changed it since the model read it. */
export function checkRevision(given: string | undefined, current: string): void {
  if (given !== current)
    throw new ToolInputError('Read it again and give its `revision`: the exercises changed or were not read');
}

/**
 * The new list of sets: each `existing` one with the changes given, and `count` new ones of the others. Without a list,
 * the current ones but those to remove.
 */
export function mergeSets<T>(
  list: readonly SetInput[] | undefined,
  current: readonly T[],
  remove?: readonly number[],
): Merged<T>[] {
  const used = new Set<number>();
  const input: readonly SetInput[] =
    list ?? current.flatMap((_, index) => (remove?.includes(index) === true ? [] : [{ existing: index }]));
  const merged = input.flatMap(({ existing: index, count = 1, ...fields }): Merged<T>[] => {
    const given = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (index !== undefined) return [{ base: existing(current, index, used, 'set'), given }];
    if (given['reps'] == null && given['durationS'] == null && given['distanceM'] == null)
      throw new ToolInputError('A new set needs reps, durationS or distanceM');
    return Array.from({ length: count }, () => ({ base: undefined, given: { kind: 'normal', ...given } }));
  });
  checkRemoved(current, used, remove, 'set');
  if (merged.length === 0) throw new ToolInputError('An exercise needs a set; remove the exercise instead');
  return merged;
}

/** Refuses exercise ids that aren't in the library or the user's custom exercises. */
export async function checkExercises(ctx: ToolContext, input: readonly { exerciseId?: string | undefined }[]) {
  const ids = input.flatMap((e) => (e.exerciseId === undefined ? [] : [e.exerciseId]));
  const known = await exerciseNames(ctx.tx, ids, ctx.locale);
  const unknown = ids.find((id) => !known.has(id));
  if (unknown !== undefined) throw new ToolInputError(`No such exercise: ${unknown}. Find it with find_exercises`);
}
