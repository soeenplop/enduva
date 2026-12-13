import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import type { ExerciseProgress } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type ExerciseHistoryEntry, exerciseProgress, type StrengthRecordSetInput } from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';

interface SetRow extends Record<string, unknown> {
  workout_id: string;
  started_at: string;
  set_id: string;
  kind: StrengthRecordSetInput['kind'];
  weight_kg: number | null;
  reps: number | null;
  completed_at: string;
}

const iso = (timestamp: string) => new Date(timestamp).toISOString();

/**
 * The user's progress on one exercise (task 2.10): per-workout bests and the all-time records over the completed sets
 * of their finished, live workouts; a workout still in progress doesn't count yet. Like the other workout reads, it
 * needs the health-data consent (`403 consent_required`). Progress follows workout references, so a deleted catalog entry still
 * shows the caller's own workout history. Without eligible sets in the caller's workouts, progress is empty.
 */
@Controller('exercises')
export class ExerciseProgressController {
  @Get(':id/progress')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ExerciseProgress> {
    await assertHealthDataConsent(tx);
    const { rows } = await tx.execute<SetRow>(
      sql`select w.id as workout_id, w.started_at, s.id as set_id, s.kind, s.weight_kg, s.reps, s.completed_at
          from app.workout_sets s
          join app.workout_exercises e on e.id = s.workout_exercise_id and e.deleted_at is null
          join app.workouts w on w.id = e.workout_id and w.deleted_at is null and w.ended_at is not null
          where e.exercise_id = ${id} and s.deleted_at is null and s.completed_at is not null
          order by w.started_at, w.id, s.sort_order, s.id`,
    );
    const history = new Map<
      string,
      ExerciseHistoryEntry<StrengthRecordSetInput> & { sets: StrengthRecordSetInput[] }
    >();
    for (const row of rows) {
      let entry = history.get(row.workout_id);
      if (entry === undefined) {
        entry = { workoutId: row.workout_id, startedAt: iso(row.started_at), sets: [] };
        history.set(row.workout_id, entry);
      }
      entry.sets.push({
        setId: row.set_id,
        kind: row.kind,
        weightKg: row.weight_kg,
        reps: row.reps,
        completedAt: iso(row.completed_at),
      });
    }
    const { sessions, records } = exerciseProgress([...history.values()]);
    return {
      exerciseId: id,
      sessions,
      records: records.map(({ kind, value, workoutId, achievedAt }) => ({ kind, value, workoutId, achievedAt })),
    };
  }
}
