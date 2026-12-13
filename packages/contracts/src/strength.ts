import * as z from 'zod';

// Strength training (task 2.2, 03-domain-model → Strength). Each `…Data` schema is the payload of a synced entity
// (ADR-0004): the whole state a sync upsert sends and a pull returns. SI units: kilograms, seconds, metres.
// Exercise, routine and folder ids are references without a guarantee: the target can be deleted meanwhile.

export const workoutSetKinds = ['normal', 'warmup', 'drop', 'failure'] as const;
export const WorkoutSetKind = z.enum(workoutSetKinds).meta({ id: 'WorkoutSetKind' });
export type WorkoutSetKind = z.output<typeof WorkoutSetKind>;

/** Most exercises per routine; most target sets per routine exercise. */
export const ROUTINE_MAX_EXERCISES = 50;
export const ROUTINE_MAX_SETS = 50;

const text = (max: number) => z.string().trim().min(1).max(max);
/** A nullable field that may also be left out: absent means `null`, so an upsert stays the whole state. */
const orNull = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);
const sortOrder = z.int().min(0).max(1_000_000).default(0);
const kilograms = z.number().min(0).max(1000);
const seconds = z.number().min(0).max(1e6);
const metres = z.number().min(0).max(1e6);
const setRpe = z.number().min(1).max(10).multipleOf(0.5);
const supersetGroup = z.int().min(0).max(100).meta({ description: 'Exercises with the same group form a superset' });

export const RoutineFolderData = z.strictObject({ name: text(100), sortOrder }).meta({ id: 'RoutineFolderData' });
export type RoutineFolderData = z.output<typeof RoutineFolderData>;

export const RoutineTargetSet = z
  .strictObject({
    kind: WorkoutSetKind,
    reps: orNull(z.int().min(0).max(10_000)).meta({ description: 'Target reps, or the lower end of a range' }),
    repsMax: orNull(z.int().min(0).max(10_000)).meta({ description: 'Upper end of a rep range' }),
    weightKg: orNull(kilograms),
    durationS: orNull(seconds),
    distanceM: orNull(metres),
    rpe: orNull(setRpe),
  })
  .meta({ description: 'A target set of a routine exercise' });
export type RoutineTargetSet = z.output<typeof RoutineTargetSet>;

export const RoutineExercise = z
  .strictObject({
    exerciseId: z.uuid(),
    supersetGroup: orNull(supersetGroup),
    restS: orNull(z.int().min(0).max(3600)).meta({ description: 'Rest after each set' }),
    notes: orNull(text(1000)),
    sets: z.array(RoutineTargetSet).max(ROUTINE_MAX_SETS),
  })
  .meta({ description: 'An exercise of a routine, in routine order' });
export type RoutineExercise = z.output<typeof RoutineExercise>;

export const RoutineData = z
  .strictObject({
    folderId: orNull(z.uuid()).meta({ description: 'A routine folder; null: not in a folder' }),
    name: text(100),
    notes: orNull(text(4000)),
    sortOrder,
    exercises: z.array(RoutineExercise).max(ROUTINE_MAX_EXERCISES),
  })
  .meta({ id: 'RoutineData' });
export type RoutineData = z.output<typeof RoutineData>;

export const WorkoutData = z
  .strictObject({
    routineId: orNull(z.uuid()).meta({ description: 'The routine it was started from' }),
    title: text(200),
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: orNull(z.iso.datetime({ offset: true })).meta({ description: 'Null while in progress' }),
    timeZone: text(64).meta({ example: 'Europe/Berlin' }),
    notes: orNull(text(4000)),
    source: z.enum(['ios', 'watch', 'web', 'hevy']),
    recordingMode: z.enum(['watch_only', 'mirrored', 'phone_only', 'none']),
    healthkitSaveOwner: z.enum(['watch', 'iphone', 'none']),
    healthkitStatus: orNull(z.enum(['recording', 'saved', 'lost'])),
    healthkitWorkoutUuid: orNull(z.uuid()),
    avgHeartRate: orNull(z.number().min(0).max(300)),
    maxHeartRate: orNull(z.number().min(0).max(300)),
    energyKcal: orNull(z.number().min(0).max(1e5)),
    rpe: orNull(z.int().min(1).max(10)).meta({ description: 'Session RPE (CR10)' }),
  })
  .refine((w) => w.endedAt === null || Date.parse(w.endedAt) >= Date.parse(w.startedAt), {
    message: 'endedAt before startedAt',
    path: ['endedAt'],
  })
  .meta({ id: 'WorkoutData' });
export type WorkoutData = z.output<typeof WorkoutData>;

export const WorkoutExerciseData = z
  .strictObject({
    workoutId: z.uuid(),
    exerciseId: z.uuid(),
    sortOrder,
    supersetGroup: orNull(supersetGroup),
    notes: orNull(text(4000)),
  })
  .meta({ id: 'WorkoutExerciseData' });
export type WorkoutExerciseData = z.output<typeof WorkoutExerciseData>;

export const WorkoutSetData = z
  .strictObject({
    workoutExerciseId: z.uuid(),
    sortOrder,
    kind: WorkoutSetKind,
    weightKg: orNull(kilograms).meta({ description: 'For assisted bodyweight exercises: the assistance' }),
    reps: orNull(z.int().min(0).max(10_000)),
    durationS: orNull(seconds),
    distanceM: orNull(metres),
    rpe: orNull(setRpe),
    rir: orNull(z.int().min(0).max(20)).meta({ description: 'Reps in reserve' }),
    completedAt: orNull(z.iso.datetime({ offset: true })).meta({ description: 'Null while not done' }),
  })
  .meta({ id: 'WorkoutSetData' });
export type WorkoutSetData = z.output<typeof WorkoutSetData>;

// REST view of the synced workouts (task 2.2): reads and deletes. Devices write through the sync push.

const synced = { id: z.uuid(), version: z.int().min(1) };
const { workoutExerciseId: _parentOfSet, ...setFields } = WorkoutSetData.shape;
const { workoutId: _parentOfExercise, ...exerciseFields } = WorkoutExerciseData.shape;

export const WorkoutSet = z.object({ ...synced, ...setFields }).meta({ id: 'WorkoutSet' });
export type WorkoutSet = z.output<typeof WorkoutSet>;

export const WorkoutExercise = z
  .object({ ...synced, ...exerciseFields, sets: z.array(WorkoutSet).meta({ description: 'In set order' }) })
  .meta({ id: 'WorkoutExercise' });
export type WorkoutExercise = z.output<typeof WorkoutExercise>;

export const WorkoutSummary = z
  .object({
    ...synced,
    ...WorkoutData.shape,
    exerciseCount: z.int().min(0),
    setCount: z.int().min(0),
  })
  .meta({ id: 'WorkoutSummary' });
export type WorkoutSummary = z.output<typeof WorkoutSummary>;

/** `GET /v1/workouts/{id}`: the workout with its live exercises and sets. */
export const Workout = z
  .object({ ...synced, ...WorkoutData.shape, exercises: z.array(WorkoutExercise).meta({ description: 'In order' }) })
  .meta({ id: 'Workout' });
export type Workout = z.output<typeof Workout>;

export const WORKOUT_LIST_MAX_LIMIT = 100;

export const WorkoutListQuery = z.strictObject({
  offset: z.coerce.number().int().min(0).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(WORKOUT_LIST_MAX_LIMIT).optional(),
});
export type WorkoutListQuery = z.output<typeof WorkoutListQuery>;

export const WorkoutList = z
  .object({ items: z.array(WorkoutSummary).meta({ description: 'Newest first' }), nextOffset: z.int().nullable() })
  .meta({ id: 'WorkoutList' });
export type WorkoutList = z.output<typeof WorkoutList>;

/**
 * `GET /v1/workouts/index`: the least needed to find a workout to delete, which stays possible after the
 * `health_data` consent is withdrawn. Paged like the list (`WorkoutListQuery`).
 */
export const WorkoutIndexItem = z
  .object({ id: z.uuid(), startedAt: z.iso.datetime({ offset: true }) })
  .meta({ id: 'WorkoutIndexItem' });
export type WorkoutIndexItem = z.output<typeof WorkoutIndexItem>;

export const WorkoutIndex = z
  .object({ items: z.array(WorkoutIndexItem).meta({ description: 'Newest first' }), nextOffset: z.int().nullable() })
  .meta({ id: 'WorkoutIndex' });
export type WorkoutIndex = z.output<typeof WorkoutIndex>;

// REST view of routines and folders (task 2.2), for the web routine editor. A write replaces the whole state, like a
// sync upsert, and an edit or delete needs `If-Match: "<version>"`.

export const RoutineFolder = z.object({ ...synced, ...RoutineFolderData.shape }).meta({ id: 'RoutineFolder' });
export type RoutineFolder = z.output<typeof RoutineFolder>;
export const RoutineFolderList = z
  .object({ items: z.array(RoutineFolder).meta({ description: 'By sort order, then name' }) })
  .meta({ id: 'RoutineFolderList' });
export type RoutineFolderList = z.output<typeof RoutineFolderList>;

export const Routine = z.object({ ...synced, ...RoutineData.shape }).meta({ id: 'Routine' });
export type Routine = z.output<typeof Routine>;
export const RoutineList = z
  .object({ items: z.array(Routine).meta({ description: 'By sort order, then name' }) })
  .meta({ id: 'RoutineList' });
export type RoutineList = z.output<typeof RoutineList>;

// Progress of one exercise (task 2.10): per-workout bests for the charts and the all-time records. Computed by
// `exerciseProgress` in @enduva/domain from the user's completed working sets (warm-ups don't count).

export const strengthRecordKinds = ['max_weight', 'est_1rm', 'max_volume_set', 'max_reps'] as const;
export const StrengthRecordKind = z.enum(strengthRecordKinds).meta({ id: 'StrengthRecordKind' });
export type StrengthRecordKind = z.output<typeof StrengthRecordKind>;

export const ExerciseProgressSession = z
  .object({
    workoutId: z.uuid(),
    startedAt: z.iso.datetime({ offset: true }),
    estOneRepMaxKg: z.number().nullable().meta({ description: 'Best estimated 1RM (Epley, sets of 1–12 reps)' }),
    maxWeightKg: z.number().nullable(),
    volumeKg: z.number().min(0).meta({ description: 'Weight × reps over the working sets' }),
    maxReps: z.int().nullable(),
  })
  .meta({ id: 'ExerciseProgressSession' });
export type ExerciseProgressSession = z.output<typeof ExerciseProgressSession>;

export const ExerciseProgressRecord = z
  .object({
    kind: StrengthRecordKind,
    value: z.number().meta({ description: 'kg, or reps for `max_reps`' }),
    workoutId: z.uuid(),
    achievedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'ExerciseProgressRecord' });
export type ExerciseProgressRecord = z.output<typeof ExerciseProgressRecord>;

export const ExerciseProgress = z
  .object({
    exerciseId: z.uuid(),
    sessions: z.array(ExerciseProgressSession).meta({ description: 'Oldest first, one per workout' }),
    records: z.array(ExerciseProgressRecord).meta({ description: 'At most one per kind' }),
  })
  .meta({ id: 'ExerciseProgress' });
export type ExerciseProgress = z.output<typeof ExerciseProgress>;

export const progressionActions = ['increase_weight', 'add_reps', 'hold', 'no_history'] as const;

export const ExerciseProgressionSuggestion = z
  .object({
    exerciseId: z.uuid(),
    action: z.enum(progressionActions).meta({
      description:
        'Double progression from the last finished workout with the exercise: `increase_weight` (every working set reached the top of the rep range; for an assisted exercise, less assistance), `add_reps` (within the range, or bodyweight), `hold` (below the range), `no_history`',
    }),
    weightKg: kilograms.nullable().meta({
      description: 'Suggested weight (assistance for an assisted exercise); null for bodyweight or without history',
    }),
    reps: z
      .int()
      .min(0)
      .max(10_000)
      .nullable()
      .meta({ description: 'Suggested reps per working set; null without history' }),
  })
  .meta({ id: 'ExerciseProgressionSuggestion' });
export type ExerciseProgressionSuggestion = z.output<typeof ExerciseProgressionSuggestion>;

export const RoutineProgression = z
  .object({
    routineId: z.uuid(),
    items: z
      .array(ExerciseProgressionSuggestion)
      .meta({ description: 'One per routine exercise with a rep target, in routine order' }),
  })
  .meta({ id: 'RoutineProgression' });
export type RoutineProgression = z.output<typeof RoutineProgression>;
