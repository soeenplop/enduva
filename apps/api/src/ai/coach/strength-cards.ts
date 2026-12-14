// The cards of the strength tools (#86 phase 2, ADR-0011): a workout or routine as a change left it, its sets grouped
// the way people write them (3 × 8 · 80 kg).
import type { Routine, RoutineTargetSet, WorkoutSetData } from '@enduva/contracts';

import { exerciseNames } from '../../exercises/read.js';
import { round } from '../context/round.js';
import { workoutVolumes } from '../context/strength.js';
import type { CardAction } from './cards.js';
import type { CardBody, ToolContext } from './tool.js';
import { loadWorkout } from './workout-tree.js';

/** Consecutive equal sets as one, with their `count`. */
function grouped<T extends object>(sets: readonly T[]): (T & { count: number })[] {
  const groups: (T & { count: number })[] = [];
  let last = '';
  for (const set of sets) {
    const key = JSON.stringify(set);
    if (key === last) groups.at(-1)!.count++;
    else groups.push({ count: 1, ...set });
    last = key;
  }
  return groups;
}

const setOf = (
  set: Pick<WorkoutSetData | RoutineTargetSet, 'kind' | 'reps' | 'weightKg' | 'durationS' | 'distanceM'>,
) => ({
  kind: set.kind,
  reps: set.reps,
  weightKg: set.weightKg,
  durationS: set.durationS,
  distanceM: set.distanceM,
});

/** The card of a live, finished workout: what was done, so without sets left open, like its volume. */
export async function workoutCard(ctx: ToolContext, action: CardAction, workoutId: string): Promise<CardBody> {
  const { workout, date, exercises } = await loadWorkout(ctx, workoutId);
  const names = await exerciseNames(
    ctx.tx,
    exercises.map((e) => e.data.exerciseId),
    ctx.locale,
  );
  return {
    kind: 'workout',
    action,
    workout: {
      workoutId,
      title: workout.data.title,
      date,
      durationMin: round((Date.parse(workout.data.endedAt!) - Date.parse(workout.data.startedAt)) / 60_000, 0)!,
      volumeKg: (await workoutVolumes(ctx.tx, [workoutId])).get(workoutId)!.volumeKg,
      rpe: workout.data.rpe,
      exercises: exercises.flatMap((e) => {
        const done = e.sets.filter((s) => s.data.completedAt !== null);
        if (done.length === 0) return [];
        return [{ name: names.get(e.data.exerciseId) ?? null, sets: grouped(done.map((s) => setOf(s.data))) }];
      }),
    },
  };
}

export async function routineCard(ctx: ToolContext, action: CardAction, routine: Routine): Promise<CardBody> {
  const names = await exerciseNames(
    ctx.tx,
    routine.exercises.map((e) => e.exerciseId),
    ctx.locale,
  );
  return {
    kind: 'routine',
    action,
    routine: {
      routineId: routine.id,
      name: routine.name,
      exercises: routine.exercises.map((e) => ({
        name: names.get(e.exerciseId) ?? null,
        restS: e.restS,
        sets: grouped(e.sets.map((s) => ({ ...setOf(s), repsMax: s.repsMax }))),
      })),
    },
  };
}
