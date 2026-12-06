import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import type { RoutineExercise, RoutineProgression } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { progressionIncrementKg, type StrengthSet, suggestProgression } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';

/** The routine contract's upper bounds (`RoutineSet`), so an applied suggestion stays savable. */
const MAX_WEIGHT_KG = 1000;
const MAX_REPS = 10_000;

interface SetRow extends Record<string, unknown> {
  exercise_id: string;
  kind: StrengthSet['kind'];
  weight_kg: number | null;
  reps: number | null;
  completed_at: string;
}

/**
 * The completed sets of each exercise's most recent finished, live workout with a progression-eligible set (a
 * completed working set with reps, like `suggestProgression` counts), in logged order.
 */
async function lastSessions(tx: Transaction, exerciseIds: readonly string[]): Promise<Map<string, StrengthSet[]>> {
  const { rows } = await tx.execute<SetRow>(
    sql`with latest as (
          select distinct on (e.exercise_id) e.exercise_id, w.id as workout_id
          from app.workout_sets s
          join app.workout_exercises e on e.id = s.workout_exercise_id and e.deleted_at is null
          join app.workouts w on w.id = e.workout_id and w.deleted_at is null and w.ended_at is not null
          where e.exercise_id = any(${`{${exerciseIds.join(',')}}`}::uuid[]) and s.deleted_at is null and s.completed_at is not null
            and s.kind <> 'warmup' and s.reps > 0
          order by e.exercise_id, w.started_at desc, w.id desc)
        select l.exercise_id, s.kind, s.weight_kg, s.reps, s.completed_at::text
        from latest l
        join app.workout_exercises e on e.workout_id = l.workout_id and e.exercise_id = l.exercise_id
          and e.deleted_at is null
        join app.workout_sets s on s.workout_exercise_id = e.id and s.deleted_at is null and s.completed_at is not null
        order by e.sort_order, e.id, s.sort_order, s.id`,
  );
  const sessions = new Map<string, StrengthSet[]>();
  for (const { exercise_id: id, kind, weight_kg: weightKg, reps, completed_at: completedAt } of rows)
    sessions.set(id, [...(sessions.get(id) ?? []), { kind, weightKg, reps, completedAt }]);
  return sessions;
}

/**
 * Progression suggestions for a routine (task 2.11): deterministic double progression per exercise from its last
 * finished workout, no AI. Like the other workout reads, it works without the health-data consent.
 */
@Controller('routines')
export class RoutineProgressionController {
  @Get(':id/progression')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<RoutineProgression> {
    const { rows } = await tx.execute<{ exercises: RoutineExercise[] }>(
      sql`select exercises from app.routines where id = ${id} and deleted_at is null`,
    );
    if (rows[0] === undefined) throw new ProblemException('not_found');
    // The rep target is the routine exercise's first normal set with reps.
    const targets = rows[0].exercises.flatMap((exercise) => {
      const set = exercise.sets.find((s) => s.kind === 'normal' && s.reps !== null && s.reps > 0);
      return set === undefined ? [] : [{ exerciseId: exercise.exerciseId, reps: set.reps!, repsMax: set.repsMax }];
    });
    const ids = [...new Set(targets.map((target) => target.exerciseId))];
    const sessions = await lastSessions(tx, ids);
    const exercises = new Map(
      (
        await tx.execute<{ id: string; type: string; equipment: string }>(
          sql`select id, type, equipment from app.exercises where id = any(${`{${ids.join(',')}}`}::uuid[])`,
        )
      ).rows.map((row) => [row.id, row]),
    );
    return {
      routineId: id,
      items: targets.map(({ exerciseId, reps, repsMax }) => {
        const exercise = exercises.get(exerciseId);
        const incrementKg = progressionIncrementKg(exercise?.equipment ?? 'other');
        const suggestion = suggestProgression(
          sessions.get(exerciseId) ?? [],
          { reps, repsMax: repsMax !== null && repsMax > reps ? repsMax : null },
          incrementKg,
        );
        let weightKg = suggestion.weightKg;
        // For assisted exercises the weight is the assistance, so progress means less of it, down to none: take the
        // increment the domain added off the last assistance instead.
        if (exercise?.type === 'assisted_bodyweight' && suggestion.action === 'increase_weight' && weightKg !== null)
          weightKg = Math.max(0, Math.round((weightKg - 2 * incrementKg) * 100) / 100);
        return {
          exerciseId,
          action: suggestion.action,
          weightKg: weightKg === null ? null : Math.min(weightKg, MAX_WEIGHT_KG),
          reps: suggestion.reps === null ? null : Math.min(suggestion.reps, MAX_REPS),
        };
      }),
    };
  }
}
