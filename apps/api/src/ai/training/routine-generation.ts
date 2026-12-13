// AI routine generation (task 2.11): the library the model picks from, and the model's answer turned into routine
// drafts. The answer is never trusted: exercise keys are resolved against the library the model was offered, and the
// program is repaired to the volume limits (`fitProgramToLimits`), so every draft passes `programViolations`.
import type { RoutineData, RoutineGenerationRequest } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { fitProgramToLimits, PROGRAM_BOUNDS, type PlannedSession, VOLUME_LIMITS } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import type { GeneratedProgramOutput, RoutineGenerationInput } from '../prompts/routine-generation.js';

/** Set-and-rep exercises the model may plan; timed and distance exercises have no rep target. */
const REP_TYPES = ['weight_reps', 'bodyweight_reps', 'weighted_bodyweight', 'assisted_bodyweight'];

export interface LibraryExercise {
  readonly id: string;
  readonly slug: string;
  readonly primaryMuscles: readonly string[];
}

/**
 * The global library exercises for the equipment (bodyweight ones always) that have a rep target, a mechanic and a
 * primary muscle, by muscle then key. Custom exercises are never offered: their names are the user's own.
 */
export async function loadLibrary(tx: Transaction, equipment: readonly string[]): Promise<LibraryExercise[]> {
  const { rows } = await tx.execute<{ id: string; slug: string; primary_muscles: string[] }>(
    sql`select id, slug, primary_muscles from app.exercises
        where owner_user_id is null and mechanic is not null and cardinality(primary_muscles) > 0
          and type = any(${`{${REP_TYPES.join(',')}}`}::text[])
          and equipment = any(${`{${['none', ...equipment].join(',')}}`}::text[])
        order by primary_muscles[1], slug`,
  );
  return rows.map((row) => ({ id: row.id, slug: row.slug, primaryMuscles: row.primary_muscles }));
}

export function generationInput(request: RoutineGenerationRequest, library: readonly LibraryExercise[]) {
  return {
    goal: request.goal,
    daysPerWeek: request.daysPerWeek,
    experience: request.experience,
    limits: { ...VOLUME_LIMITS[request.experience], repsMin: PROGRAM_BOUNDS.minReps, repsMax: PROGRAM_BOUNDS.maxReps },
    catalog: library.map((exercise) => ({ slug: exercise.slug, muscle: exercise.primaryMuscles[0]! })),
  } satisfies RoutineGenerationInput;
}

/**
 * A model-supplied name as database text within `max` UTF-16 units (the routine contract's 100 by default): control
 * characters (NUL included) become spaces, lone surrogates are replaced, and the cut never splits a surrogate pair.
 */
export function name(value: string, fallback: string, max = 100): string {
  const clean = value
    .toWellFormed()
    .replace(/\p{Cc}/gu, ' ')
    .trim();
  const cut = clean.slice(0, max);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trim() || fallback;
}

/**
 * The model's program as routine drafts within the limits, one per requested training day, or `undefined` if fewer
 * usable sessions are left (the user asked for that many days; a shorter week isn't what they chose). Sessions keep
 * the model's order (`sortOrder`); each exercise gets its sets as normal sets of the rep target, without weights.
 */
export function programDrafts(
  output: GeneratedProgramOutput,
  request: RoutineGenerationRequest,
  library: readonly LibraryExercise[],
): { name: string; routines: RoutineData[] } | undefined {
  const bySlug = new Map(library.map((exercise) => [exercise.slug, exercise]));
  const byId = new Map(library.map((exercise) => [exercise.id, exercise]));
  const planned: PlannedSession[] = output.sessions.map((session) => ({
    name: session.name,
    exercises: session.exercises.map(({ exercise, ...plan }) => ({
      // An unknown key stays unresolved, so the repair drops it.
      exerciseId: bySlug.get(exercise)?.id ?? `unknown:${exercise}`,
      ...plan,
    })),
  }));
  const fitted = fitProgramToLimits(
    planned,
    request.daysPerWeek,
    VOLUME_LIMITS[request.experience],
    (id) => byId.get(id)?.primaryMuscles,
  );
  if (fitted.length < request.daysPerWeek) return undefined;
  return {
    name: name(output.name, 'Program'),
    routines: fitted.map((session, index) => ({
      folderId: null,
      name: name(session.name, `Day ${index + 1}`),
      notes: null,
      sortOrder: index,
      exercises: session.exercises.map((exercise) => ({
        exerciseId: exercise.exerciseId,
        supersetGroup: null,
        restS: exercise.restS,
        notes: null,
        sets: Array.from({ length: exercise.sets }, () => ({
          kind: 'normal' as const,
          reps: exercise.reps,
          repsMax: exercise.repsMax,
          weightKg: null,
          durationS: null,
          distanceM: null,
          rpe: null,
        })),
      })),
    })),
  };
}
