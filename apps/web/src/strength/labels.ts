import type {
  ExerciseCreateForce,
  ExerciseCreateMechanic,
  ExerciseEquipment,
  ExerciseMuscle,
  ExerciseType,
  WorkoutSetKind,
} from '@enduva/api-client';
import { m } from '../paraglide/messages.js';

// Display names for the exercise library's codes, in the order the filters and forms list them.

export const muscleName: Record<ExerciseMuscle, () => string> = {
  abdominals: m.muscle_abdominals,
  abductors: m.muscle_abductors,
  adductors: m.muscle_adductors,
  biceps: m.muscle_biceps,
  calves: m.muscle_calves,
  chest: m.muscle_chest,
  forearms: m.muscle_forearms,
  glutes: m.muscle_glutes,
  hamstrings: m.muscle_hamstrings,
  lats: m.muscle_lats,
  lower_back: m.muscle_lower_back,
  middle_back: m.muscle_middle_back,
  neck: m.muscle_neck,
  quadriceps: m.muscle_quadriceps,
  shoulders: m.muscle_shoulders,
  traps: m.muscle_traps,
  triceps: m.muscle_triceps,
};

export const equipmentName: Record<ExerciseEquipment, () => string> = {
  none: m.equipment_none,
  barbell: m.equipment_barbell,
  dumbbell: m.equipment_dumbbell,
  kettlebell: m.equipment_kettlebell,
  machine: m.equipment_machine,
  cable: m.equipment_cable,
  bands: m.equipment_bands,
  ez_bar: m.equipment_ez_bar,
  exercise_ball: m.equipment_exercise_ball,
  medicine_ball: m.equipment_medicine_ball,
  foam_roll: m.equipment_foam_roll,
  other: m.equipment_other,
};

export const exerciseTypeName: Record<ExerciseType, () => string> = {
  weight_reps: m.exercise_type_weight_reps,
  bodyweight_reps: m.exercise_type_bodyweight_reps,
  weighted_bodyweight: m.exercise_type_weighted_bodyweight,
  assisted_bodyweight: m.exercise_type_assisted_bodyweight,
  duration: m.exercise_type_duration,
  distance_duration: m.exercise_type_distance_duration,
};

export const mechanicName: Record<NonNullable<ExerciseCreateMechanic>, () => string> = {
  compound: m.exercise_mechanic_compound,
  isolation: m.exercise_mechanic_isolation,
};

export const forceName: Record<NonNullable<ExerciseCreateForce>, () => string> = {
  push: m.exercise_force_push,
  pull: m.exercise_force_pull,
  static: m.exercise_force_static,
};

export const setKindName: Record<WorkoutSetKind, () => string> = {
  normal: m.set_kind_normal,
  warmup: m.set_kind_warmup,
  drop: m.set_kind_drop,
  failure: m.set_kind_failure,
};

export const keysOf = <K extends string>(record: Record<K, unknown>) => Object.keys(record) as K[];
