import * as z from 'zod';

// Exercise library (task 2.1): the seeded global library and the user's private custom exercises. The value lists
// match the database checks (packages/db/src/schema/exercise.ts).

export const EXERCISE_LIST_MAX_LIMIT = 100;
export const EXERCISE_NAME_MAX_LENGTH = 120;

export const ExerciseType = z
  .enum([
    'weight_reps',
    'bodyweight_reps',
    'weighted_bodyweight',
    'assisted_bodyweight',
    'duration',
    'distance_duration',
  ])
  .meta({ id: 'ExerciseType', description: 'How a set of the exercise is logged' });
export const ExerciseEquipment = z
  .enum([
    'none',
    'barbell',
    'dumbbell',
    'kettlebell',
    'machine',
    'cable',
    'bands',
    'ez_bar',
    'exercise_ball',
    'medicine_ball',
    'foam_roll',
    'other',
  ])
  .meta({ id: 'ExerciseEquipment' });
export const ExerciseMuscle = z
  .enum([
    'abdominals',
    'abductors',
    'adductors',
    'biceps',
    'calves',
    'chest',
    'forearms',
    'glutes',
    'hamstrings',
    'lats',
    'lower_back',
    'middle_back',
    'neck',
    'quadriceps',
    'shoulders',
    'traps',
    'triceps',
  ])
  .meta({ id: 'ExerciseMuscle' });
// Inline (no component id), so `.nullable()` becomes `type: ['string', 'null']` for the Swift generator.
export const ExerciseMechanic = z.enum(['compound', 'isolation']);
export const ExerciseForce = z.enum(['push', 'pull', 'static']);
export const ExerciseLocale = z.enum(['de', 'en']).meta({ id: 'ExerciseLocale' });

const isPrintable = (value: string) => value.isWellFormed() && !/\p{Cc}/u.test(value);
const name = z.string().trim().min(1).max(EXERCISE_NAME_MAX_LENGTH).refine(isPrintable);
const muscles = z
  .array(ExerciseMuscle)
  .max(17)
  .refine((list) => new Set(list).size === list.length, 'duplicate');

/** An exercise in the list: its name in the requested locale, or in English, or its only one. */
export const ExerciseSummary = z
  .object({
    id: z.uuid(),
    /** true: the user's own exercise; false: from the global library. */
    custom: z.boolean(),
    /** Locale of `name`. */
    locale: ExerciseLocale,
    name: z.string(),
    type: ExerciseType,
    equipment: ExerciseEquipment,
    primaryMuscles: z.array(ExerciseMuscle),
    secondaryMuscles: z.array(ExerciseMuscle),
    mechanic: ExerciseMechanic.nullable(),
    force: ExerciseForce.nullable(),
  })
  .meta({ id: 'ExerciseSummary' });
export type ExerciseSummary = z.output<typeof ExerciseSummary>;

export const Exercise = ExerciseSummary.extend({
  aliases: z.array(z.string()),
  /** One entry per step; falls back to English when the locale has none. */
  instructions: z.array(z.string()),
}).meta({ id: 'Exercise' });
export type Exercise = z.output<typeof Exercise>;

export const ExerciseListQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional().meta({ description: 'Part of a name or alias, in any locale' }),
  /** Locale of the names; default: the profile's, else `en`. */
  locale: ExerciseLocale.optional(),
  /** A primary muscle. */
  muscle: ExerciseMuscle.optional(),
  equipment: ExerciseEquipment.optional(),
  offset: z.coerce.number().int().min(0).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(EXERCISE_LIST_MAX_LIMIT).optional(),
});
export type ExerciseListQuery = z.output<typeof ExerciseListQuery>;

export const ExerciseList = z
  .object({
    items: z.array(ExerciseSummary).meta({ description: 'Sorted by name' }),
    nextOffset: z.int().nullable(),
  })
  .meta({ id: 'ExerciseList' });
export type ExerciseList = z.output<typeof ExerciseList>;

/** `POST /v1/exercises`: a custom exercise, named in one locale. */
export const ExerciseCreate = z
  .strictObject({
    locale: ExerciseLocale,
    name,
    type: ExerciseType,
    equipment: ExerciseEquipment,
    primaryMuscles: muscles,
    secondaryMuscles: muscles.default([]),
    mechanic: ExerciseMechanic.nullable().default(null),
    force: ExerciseForce.nullable().default(null),
  })
  .meta({ id: 'ExerciseCreate' });
export type ExerciseCreate = z.output<typeof ExerciseCreate>;

/** `PATCH /v1/exercises/{id}`: a missing field stays, `null` clears mechanic or force. */
export const ExerciseUpdate = z
  .strictObject({
    name: name.optional(),
    type: ExerciseType.optional(),
    equipment: ExerciseEquipment.optional(),
    primaryMuscles: muscles.optional(),
    secondaryMuscles: muscles.optional(),
    mechanic: ExerciseMechanic.nullable().optional(),
    force: ExerciseForce.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'at least one field must be set' })
  .meta({ id: 'ExerciseUpdate', override: { minProperties: 1 } });
export type ExerciseUpdate = z.output<typeof ExerciseUpdate>;
