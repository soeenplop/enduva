import { RoutineData, RoutineFolderData, WorkoutData, WorkoutExerciseData, WorkoutSetData } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { queueWorkoutAnalysisOnIngest, removeWorkoutAnalysis } from '../ai/training/workout-analysis.js';
import { hasActiveConsent } from '../consent/consent.js';
import type { SyncEntity, SyncRow } from '../sync/entity.js';
import { refreshCompletion } from '../plans/completion.js';
import { refreshWorkoutLoad } from '../training-load/workout-load.js';

// The synced strength entities (task 2.2, 03-domain-model → Strength). Routines and folders are training plans, not
// health data. Workouts, their exercises and sets are: creating, editing or restoring one needs an active
// `health_data` consent (task 0.13a), a delete doesn't.

const healthData = {
  healthData: true,
  admit: async (tx: Transaction, op: string) =>
    op === 'delete' || (await hasActiveConsent(tx, 'health_data')) ? undefined : 'consent_required',
} as const satisfies Pick<SyncEntity, 'healthData' | 'admit'>;

export const ROUTINE_FOLDER_COLUMNS = {
  name: 'name',
  sortOrder: 'sort_order',
} as const satisfies Record<keyof RoutineFolderData, string>;

export const ROUTINE_COLUMNS = {
  folderId: 'folder_id',
  name: 'name',
  notes: 'notes',
  sortOrder: 'sort_order',
  exercises: 'exercises',
} as const satisfies Record<keyof RoutineData, string>;

export const WORKOUT_COLUMNS = {
  routineId: 'routine_id',
  title: 'title',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  timeZone: 'time_zone',
  notes: 'notes',
  source: 'source',
  recordingMode: 'recording_mode',
  healthkitSaveOwner: 'healthkit_save_owner',
  healthkitStatus: 'healthkit_status',
  healthkitWorkoutUuid: 'healthkit_workout_uuid',
  avgHeartRate: 'avg_heart_rate',
  maxHeartRate: 'max_heart_rate',
  energyKcal: 'energy_kcal',
  rpe: 'rpe',
} as const satisfies Record<keyof WorkoutData, string>;

export const WORKOUT_EXERCISE_COLUMNS = {
  workoutId: 'workout_id',
  exerciseId: 'exercise_id',
  sortOrder: 'sort_order',
  supersetGroup: 'superset_group',
  notes: 'notes',
} as const satisfies Record<keyof WorkoutExerciseData, string>;

export const WORKOUT_SET_COLUMNS = {
  workoutExerciseId: 'workout_exercise_id',
  sortOrder: 'sort_order',
  kind: 'kind',
  weightKg: 'weight_kg',
  reps: 'reps',
  durationS: 'duration_s',
  distanceM: 'distance_m',
  rpe: 'rpe',
  rir: 'rir',
  completedAt: 'completed_at',
} as const satisfies Record<keyof WorkoutSetData, string>;

/**
 * Tombstones the live sets of a workout exercise, or the live exercises and sets of a workout:
 * a delete takes the children with it, so no device keeps sets of a deleted workout. A device that deleted them
 * itself gets a conflict carrying the tombstone and drops its mutation (ADR-0004).
 */
export async function tombstoneChildren(
  tx: Transaction,
  parent: { readonly workoutId: string } | { readonly workoutExerciseId: string },
): Promise<void> {
  const exercises =
    'workoutId' in parent
      ? sql`select id from app.workout_exercises where workout_id = ${parent.workoutId}`
      : sql`select ${parent.workoutExerciseId}::uuid`;
  await tx.execute(
    sql`update app.workout_sets set deleted_at = now()
        where workout_exercise_id in (${exercises}) and deleted_at is null`,
  );
  if ('workoutId' in parent)
    await tx.execute(
      sql`update app.workout_exercises set deleted_at = now()
          where workout_id = ${parent.workoutId} and deleted_at is null`,
    );
}

export const routineFolderEntity: SyncEntity = {
  name: 'routine_folder',
  table: { schema: 'app', name: 'routine_folders' },
  payload: RoutineFolderData,
  columns: ROUTINE_FOLDER_COLUMNS,
};

export const routineEntity: SyncEntity = {
  name: 'routine',
  table: { schema: 'app', name: 'routines' },
  // `exercises` goes to a jsonb column as JSON text: a JavaScript array would be sent as a Postgres array.
  payload: RoutineData.transform((data) => ({ ...data, exercises: JSON.stringify(data.exercises) })),
  columns: ROUTINE_COLUMNS,
};

export const workoutEntity: SyncEntity = {
  name: 'workout',
  table: { schema: 'app', name: 'workouts' },
  payload: WorkoutData,
  columns: WORKOUT_COLUMNS,
  ...healthData,
  afterApply: async (tx, row) => {
    if (row.deleted_at !== null) {
      await tombstoneChildren(tx, { workoutId: row.id });
      await removeWorkoutAnalysis(tx, row.id);
    }
    await refreshWorkoutLoad(tx, row.id);
    await refreshCompletion(tx, { kind: 'workout', id: row.id }, row.version === 1);
  },
};

export const workoutExerciseEntity: SyncEntity = {
  name: 'workout_exercise',
  table: { schema: 'app', name: 'workout_exercises' },
  payload: WorkoutExerciseData,
  columns: WORKOUT_EXERCISE_COLUMNS,
  ...healthData,
  afterApply: async (tx, row) => {
    if (row.deleted_at !== null) await tombstoneChildren(tx, { workoutExerciseId: row.id });
  },
};

export const workoutSetEntity: SyncEntity = {
  name: 'workout_set',
  table: { schema: 'app', name: 'workout_sets' },
  payload: WorkoutSetData,
  columns: WORKOUT_SET_COLUMNS,
  ...healthData,
};

export const STRENGTH_ENTITIES: readonly SyncEntity[] = [
  routineFolderEntity,
  routineEntity,
  workoutEntity,
  workoutExerciseEntity,
  workoutSetEntity,
];

/**
 * What follows a written workout, whoever wrote it: its children of a delete, load, plan completion and, with AI
 * configured (`quota`), the analysis of a finished one. `row` as the write left it.
 */
export async function afterWorkoutWrite(tx: Transaction, row: SyncRow, quota: number | undefined): Promise<void> {
  await workoutEntity.afterApply?.(tx, row);
  if (row.deleted_at === null && quota !== undefined) await queueWorkoutAnalysisOnIngest(tx, row.id, quota);
}

/**
 * `STRENGTH_ENTITIES` with a workout that also queues its AI analysis once it is finished (#520), for when AI is
 * configured: with `quota`, the user's `AI_DAILY_QUOTA`.
 */
export const analysedStrengthEntities = (quota: number): readonly SyncEntity[] =>
  STRENGTH_ENTITIES.map((entity) =>
    entity !== workoutEntity
      ? entity
      : {
          ...workoutEntity,
          afterApply: (tx, row) => afterWorkoutWrite(tx, row, quota),
        },
  );
