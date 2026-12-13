import { Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  type Workout,
  type WorkoutExercise,
  type WorkoutIndex,
  type WorkoutList,
  WorkoutListQuery,
  type WorkoutSet,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { removeWorkoutAnalysis } from '../ai/training/workout-analysis.js';
import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import type { SyncRow } from '../sync/entity.js';
import { refreshCompletion } from '../plans/completion.js';
import { refreshWorkoutLoad } from '../training-load/workout-load.js';
import { tombstoneChildren, WORKOUT_COLUMNS, WORKOUT_EXERCISE_COLUMNS, WORKOUT_SET_COLUMNS } from './entities.js';

const DEFAULT_LIMIT = 20;

/** A row (`to_jsonb`, column names) as its API fields: `id`, `version` and the payload fields of `columns`. */
function fields<T>(row: SyncRow, columns: Readonly<Record<string, string>>, omit?: string): T {
  const entries = Object.entries(columns).filter(([field]) => field !== omit);
  return {
    id: row.id,
    version: row.version,
    ...Object.fromEntries(entries.map(([field, column]) => [field, row[column] ?? null])),
  } as T;
}

/** The history's rows: finished workouts, and every one not logged on the web (the web logger's unfinished uploads). */
const inHistory = sql`w.deleted_at is null and (w.source <> 'web' or w.ended_at is not null)`;

/**
 * REST view of the synced workouts (task 2.2), for the web history and detail. Devices write through the sync push
 * (ADR-0004). The web logger's unfinished uploads stay outside history. Like activities, reading needs the health-data
 * consent (`403 consent_required`, task 0.13a); deleting doesn't, and the index lists what there is to delete.
 */
@Controller('workouts')
export class WorkoutsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<WorkoutList> {
    const parsed = WorkoutListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { offset = 0, limit = DEFAULT_LIMIT } = parsed.data;
    await assertHealthDataConsent(tx);
    const { rows } = await tx.execute<{ row: SyncRow; exercises: number; sets: number }>(
      sql`select to_jsonb(w) as row,
                 (select count(*)::int from app.workout_exercises e
                  where e.workout_id = w.id and e.deleted_at is null) as exercises,
                 (select count(*)::int from app.workout_exercises e
                  join app.workout_sets s on s.workout_exercise_id = e.id and s.deleted_at is null
                  where e.workout_id = w.id and e.deleted_at is null) as sets
          from app.workouts w where ${inHistory}
          order by w.started_at desc, w.id desc offset ${offset} limit ${limit + 1}`,
    );
    const items = rows.slice(0, limit).map(({ row, exercises, sets }) => ({
      ...fields<Workout>(row, WORKOUT_COLUMNS),
      exerciseCount: exercises,
      setCount: sets,
    }));
    return { items, nextOffset: rows.length > limit ? offset + limit : null };
  }

  /** Ids and start times only, so a workout can be deleted without the consent. Before `:id`, which it would match. */
  @Get('index')
  @Header('Cache-Control', 'no-store')
  async index(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<WorkoutIndex> {
    const parsed = WorkoutListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { offset = 0, limit = DEFAULT_LIMIT } = parsed.data;
    const { rows } = await tx.execute<{ id: string; started_at: string }>(
      sql`select w.id, w.started_at from app.workouts w where ${inHistory}
          order by w.started_at desc, w.id desc offset ${offset} limit ${limit + 1}`,
    );
    return {
      items: rows.slice(0, limit).map((row) => ({ id: row.id, startedAt: new Date(row.started_at).toISOString() })),
      nextOffset: rows.length > limit ? offset + limit : null,
    };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<Workout> {
    await assertHealthDataConsent(tx);
    const { rows } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(w) as row from app.workouts w where w.id = ${id} and ${inHistory}`,
    );
    const workout = rows[0]?.row;
    if (workout === undefined) throw new ProblemException('not_found');
    const { rows: exercises } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(e) as row from app.workout_exercises e
          where e.workout_id = ${id} and e.deleted_at is null order by e.sort_order, e.id`,
    );
    const { rows: sets } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(s) as row from app.workout_sets s
          join app.workout_exercises e on e.id = s.workout_exercise_id
          where e.workout_id = ${id} and e.deleted_at is null and s.deleted_at is null
          order by s.sort_order, s.id`,
    );
    return {
      ...fields<Omit<Workout, 'exercises'>>(workout, WORKOUT_COLUMNS),
      exercises: exercises.map(({ row }) => ({
        ...fields<Omit<WorkoutExercise, 'sets'>>(row, WORKOUT_EXERCISE_COLUMNS, 'workoutId'),
        sets: sets
          .filter((set) => set.row['workout_exercise_id'] === row.id)
          .map((set) => fields<WorkoutSet>(set.row, WORKOUT_SET_COLUMNS, 'workoutExerciseId')),
      })),
    };
  }

  /** Deletes the workout with its exercises and sets: tombstones that devices pull (ADR-0004). `204`. */
  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async delete(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await tx.execute(sql`select app.sync_begin()`);
    const { rowCount } = await tx.execute(
      sql`update app.workouts set deleted_at = now() where id = ${id} and deleted_at is null`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
    await tombstoneChildren(tx, { workoutId: id });
    await removeWorkoutAnalysis(tx, id);
    await refreshWorkoutLoad(tx, id);
    await refreshCompletion(tx, { kind: 'workout', id }, false);
  }
}
