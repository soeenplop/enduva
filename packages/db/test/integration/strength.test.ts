// Strength (task 2.2): a workout's exercises and sets belong to a parent of the same user (composite foreign keys),
// and the purge of an expired workout tombstone takes its children with it. The cross-tenant matrix and the synced-
// table checklist cover the tables themselves (rls.test.ts, sync.test.ts).
import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withUserTx, withWorkerTx, type Database } from '../../src/index.js';
import { adminUrl, apiUrl, claimsFor, openDatabase, pgCode, rolledBack, USER_A, workerUrl } from './support.js';

/** The seeded workout and its exercise of B (supabase/seed.sql). */
const B_WORKOUT = '0000000b-0000-4000-8000-0000000000ba';
const B_WORKOUT_EXERCISE = '0000000b-0000-4000-8000-0000000000bb';

describe('strength tables', () => {
  let api: Database;
  let worker: Database;
  let admin: Database;
  beforeAll(() => {
    api = openDatabase(apiUrl('pooler'));
    worker = openDatabase(workerUrl('pooler'));
    admin = openDatabase(adminUrl());
  });
  afterAll(async () => {
    await Promise.all([api.$client.end(), worker.$client.end(), admin.$client.end()]);
  });

  it.each([
    [
      'an exercise in another user’s workout',
      sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
          values (gen_random_uuid(), ${USER_A}, ${B_WORKOUT}, gen_random_uuid(), 1)`,
    ],
    [
      'a set of another user’s workout exercise',
      sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind)
          values (gen_random_uuid(), ${USER_A}, ${B_WORKOUT_EXERCISE}, 1, 'normal')`,
    ],
  ])('refuses %s', async (_, statement) => {
    const code = await rolledBack(
      (fn) => withUserTx(api, claimsFor(USER_A), fn),
      async (tx) => {
        try {
          await tx.execute(statement);
          return 'inserted';
        } catch (error) {
          return pgCode(error);
        }
      },
    );
    expect(code).toBe('23503');
  });

  it('purges a workout’s exercises and sets with its expired tombstone', async () => {
    const [workout, exercise] = [randomUUID(), randomUUID()];
    // A workout tombstone past the retention window with a live exercise and set, written as A (the stamp trigger).
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: USER_A })}, true)`);
      await tx.execute(
        sql`insert into app.workouts (id, user_id, title, started_at, time_zone, source, recording_mode,
              healthkit_save_owner, deleted_at)
            values (${workout}, ${USER_A}, 'Purged', now(), 'Europe/Berlin', 'web', 'none', 'none',
              now() - interval '91 days')`,
      );
      await tx.execute(
        sql`insert into app.workout_exercises (id, user_id, workout_id, exercise_id, sort_order)
            values (${exercise}, ${USER_A}, ${workout}, gen_random_uuid(), 0)`,
      );
      await tx.execute(
        sql`insert into app.workout_sets (id, user_id, workout_exercise_id, sort_order, kind)
            values (gen_random_uuid(), ${USER_A}, ${exercise}, 0, 'normal')`,
      );
    });
    try {
      // The worker's purge (apps/api/src/sync/purge.ts) deletes the expired rows of each table as the user.
      const left = await withWorkerTx(worker, USER_A, async (tx) => {
        const purged = await tx.execute(sql`delete from app.workouts where id = ${workout}`);
        const { rows } = await tx.execute<{ n: string }>(
          sql`select (select count(*) from app.workout_exercises where id = ${exercise})
                   + (select count(*) from app.workout_sets where workout_exercise_id = ${exercise}) as n`,
        );
        return { purged: purged.rowCount, children: Number(rows[0]?.n) };
      });
      expect(left).toEqual({ purged: 1, children: 0 });
    } finally {
      await admin.execute(sql`delete from app.workouts where id = ${workout}`);
    }
  });
});
