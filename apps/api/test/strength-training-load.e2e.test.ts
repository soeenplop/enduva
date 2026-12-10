// Strength sessions in the training load (task 2.12, ADR-0006) against the LOCAL Supabase stack: a workout's load from
// its session RPE (`srpe_if`) on a sync push, the daily CTL/ATL/TSB series with workouts and activities together, a
// moved, a deleted and a future-dated workout, the backfill of workouts logged before the task even after an older
// worker drained the recompute queue, and the catch-up migration for workouts the old API saved after the backfill.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { consentVersions, SyncPushResponse, type WorkoutData } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { dailyLoadSeries, type DatedLoad } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Storage, supabaseStorage } from '../src/storage/storage.js';
import { backfillUserWorkoutLoads, recomputeConsentedUserLoad } from '../src/training-load/recompute.js';
import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn(
    '[skipped] local Supabase is not running: strength training load e2e tests need `db:start` + `db:reset`',
  );

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

/** The day `days` before today (UTC); noon UTC is the same local day in Europe/Berlin. */
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => `${date}T${time}:00.000Z`;

/** A finished one-hour workout on `date` at RPE 8: load 100. */
const workout = (date: string, overrides: Partial<WorkoutData> = {}): WorkoutData => ({
  routineId: null,
  title: 'Push A',
  startedAt: at(date, '11:00'),
  endedAt: at(date, '12:00'),
  timeZone: 'Europe/Berlin',
  notes: null,
  source: 'watch',
  recordingMode: 'mirrored',
  healthkitSaveOwner: 'watch',
  healthkitStatus: 'saved',
  healthkitWorkoutUuid: null,
  avgHeartRate: null,
  maxHeartRate: null,
  energyKcal: null,
  rpe: 8,
  ...overrides,
});

const strength = (date: string, load: number): DatedLoad => ({
  date,
  load,
  method: 'srpe_if',
  sport: 'strength',
  isEstimate: false,
});

/** Rolls back the transaction it is thrown from, carrying what the transaction saw. */
class Rollback extends Error {
  constructor(readonly marked: string[]) {
    super('rollback');
  }
}

describe.skipIf(auth === undefined)('strength training load (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let storage: Storage;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    const consent = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(consent);
    expect(res.status).toBe(200);
    return session;
  }
  async function push(user: Session, entity: string, entityId: string, payload: unknown, baseVersion?: number) {
    const mutations = [{ mutationId: randomUUID(), entity, entityId, op: 'upsert', baseVersion, payload }];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
  }
  const loadOf = async (id: string) =>
    (
      await admin.execute<{ load: number | null; method: string | null; version: string; date: string | null }>(
        sql`select load_value as load, method, workout_version::text as version, local_date::text as date
            from app.workout_load where workout_id = ${id}`,
      )
    ).rows[0];
  const recompute = (user: Session) => recomputeConsentedUserLoad(worker, storage, user.userId);
  const seriesOf = async (user: Session) =>
    (
      await admin.execute<{ date: string; load: number; ctl: number; atl: number; tsb: number }>(
        sql`select date::text, load, ctl, atl, tsb from app.daily_training_load where user_id = ${user.userId}
            order by date`,
      )
    ).rows;
  const day = (rows: Awaited<ReturnType<typeof seriesOf>>, date: string) => rows.find((d) => d.date === date)!;

  it('takes the feed lock before recomputing stale loads while sync edits both sessions', async () => {
    const user = await newUser();
    const date = daysAgo(2);
    const activityId = randomUUID();
    const workoutId = randomUUID();
    const run = activityData({ startedAt: at(date, '07:00'), durationS: 3600, rpe: 8 });
    await push(user, 'activity', activityId, run);
    await push(user, 'workout', workoutId, workout(date));
    await admin.execute(sql`delete from app.activity_load where activity_id = ${activityId}`);
    await admin.execute(sql`delete from app.workout_load where workout_id = ${workoutId}`);

    const mutations = [
      { entity: 'workout', entityId: workoutId, payload: workout(date, { rpe: 6 }) },
      { entity: 'activity', entityId: activityId, payload: { ...run, rpe: 6 } },
    ].map((mutation) => ({ ...mutation, mutationId: randomUUID(), op: 'upsert', baseVersion: 1 }));

    let job: Promise<boolean> | undefined;
    const edit = () => http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    let sync: Promise<Awaited<ReturnType<typeof edit>>> | undefined;
    try {
      await admin.transaction(async (tx) => {
        await tx.execute(sql`select 1 from app.sync_state where user_id = ${user.userId} for update`);
        const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        const waitsOnFeed = (query: string, blocker?: number) =>
          expect
            .poll(async () => {
              const { rows: waiting } = await admin.execute<{ waiting: boolean }>(
                sql`select exists (select from pg_stat_activity
                    where query like ${query} and ${
                      blocker === undefined
                        ? sql`cardinality(pg_blocking_pids(pid)) > 0`
                        : sql`${blocker} = any(pg_blocking_pids(pid))`
                    }) as waiting`,
              );
              return waiting[0]?.waiting;
            })
            .toBe(true);

        job = recompute(user);
        void job.catch(() => undefined);
        await waitsOnFeed('%from app.sync_state%for update%', rows[0]!.pid);
        const { rows: loadLocks } = await admin.execute(
          sql`select relation::regclass::text as relation from pg_locks join pg_stat_activity using (pid)
              where ${rows[0]!.pid} = any(pg_blocking_pids(pid)) and query like '%from app.sync_state%for update%'
                and relation in ('app.activities'::regclass, 'app.workouts'::regclass, 'app.activity_load'::regclass,
                                 'app.workout_load'::regclass, 'app.training_load_recompute'::regclass)`,
        );
        expect(loadLocks).toEqual([]);

        sync = Promise.resolve(edit());
        void sync.catch(() => undefined);
        await waitsOnFeed('%select app.sync_begin()%');
      });
    } finally {
      await Promise.allSettled([job, sync]);
    }

    expect(await job).toBe(true);
    const response = (await sync)!;
    expect(response.status).toBe(200);
    expect(SyncPushResponse.parse(response.body).results.map(({ status, version }) => [status, version])).toEqual([
      ['applied', 2],
      ['applied', 2],
    ]);
    await recompute(user);
    expect(day(await seriesOf(user), date).load).toBeCloseTo(2 * 100 * 0.875 ** 2);
  });

  it('computes a workout’s load from its RPE once it ends, labelled srpe_if', async () => {
    const user = await newUser();
    const id = randomUUID();
    const date = daysAgo(3);
    // In progress and unrated: no load, not zero.
    await push(user, 'workout', id, workout(date, { endedAt: null, rpe: null }));
    expect(await loadOf(id)).toMatchObject({ load: null, method: null, version: '1', date });

    // Finished after 45 minutes at RPE 5: 0.75 h × 0.8125² × 100.
    await push(user, 'workout', id, workout(date, { endedAt: at(date, '11:45'), rpe: 5 }), 1);
    const rated = await loadOf(id);
    expect(rated).toMatchObject({ method: 'srpe_if', version: '2' });
    expect(rated!.load).toBeCloseTo(75 * 0.8125 ** 2);
  });

  it('adds workouts to CTL/ATL/TSB with activities, and follows a moved and a deleted workout', async () => {
    const user = await newUser();
    const [first, second] = [daysAgo(4), daysAgo(2)];
    // A run (1 h at RPE 8) and a workout on the same day, another workout two days later.
    await push(
      user,
      'activity',
      randomUUID(),
      activityData({ startedAt: at(first, '07:00'), durationS: 3600, rpe: 8 }),
    );
    const moved = randomUUID();
    await push(user, 'workout', moved, workout(first));
    await push(user, 'workout', randomUUID(), workout(second));
    expect(await recompute(user)).toBe(true);
    const series = await seriesOf(user);
    const today = series.at(-1)!.date;
    const run: DatedLoad = { date: first, load: 100, method: 'srpe_if', sport: 'run', isEstimate: false };
    const expected = dailyLoadSeries([run, strength(first, 100), strength(second, 100)], { to: today });
    expect(series.map((d) => [d.date, d.load])).toEqual(expected.map((d) => [d.date, d.load]));
    series.forEach((d, i) => {
      expect(d.ctl).toBeCloseTo(expected[i]!.ctl);
      expect(d.atl).toBeCloseTo(expected[i]!.atl);
      expect(d.tsb).toBeCloseTo(expected[i]!.tsb);
    });

    // Moved a day later: its old day keeps only the run.
    const later = daysAgo(3);
    await push(user, 'workout', moved, workout(later), 1);
    await recompute(user);
    const afterMove = await seriesOf(user);
    expect(day(afterMove, first).load).toBeCloseTo(100);
    expect(day(afterMove, later).load).toBeCloseTo(100);

    // Deleted through the REST view: its day goes back to zero.
    const res = await http(app).delete(`/v1/workouts/${moved}`).set('authorization', bearer(user));
    expect(res.status).toBe(204);
    await recompute(user);
    expect(day(await seriesOf(user), later).load).toBe(0);
  });

  it('takes a future-dated workout’s day back to zero once it is deleted', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, 'workout', randomUUID(), workout(daysAgo(2)));
    await push(user, 'workout', id, workout(daysAgo(-3)));
    await recompute(user);
    expect((await seriesOf(user)).at(-1)).toMatchObject({ date: daysAgo(-3), load: 100 });

    const res = await http(app).delete(`/v1/workouts/${id}`).set('authorization', bearer(user));
    expect(res.status).toBe(204);
    await recompute(user);
    const series = await seriesOf(user);
    // The series still ends on its day, now at zero load like the days before it.
    expect(series.at(-1)!.date).toBe(daysAgo(-3));
    expect(series.filter((d) => d.date > daysAgo(0)).every((d) => d.load === 0)).toBe(true);
  });

  it('backfills workouts without a load even after an older worker drained the queue', async () => {
    const user = await newUser();
    const [older, newer] = [randomUUID(), randomUUID()];
    const [first, second] = [daysAgo(5), daysAgo(1)];
    await push(user, 'workout', older, workout(first));
    // Written by the old API during the deploy, after the migration.
    await push(user, 'workout', newer, workout(second));
    // As before this task: no load rows. The old worker drained the recompute request; the marker it can't see stays.
    await admin.execute(sql`delete from app.workout_load where workout_id in (${older}, ${newer})`);
    await admin.execute(sql`delete from app.training_load_recompute where user_id = ${user.userId}`);
    await admin.execute(sql`insert into app.workout_load_backfill (user_id) values (${user.userId})`);

    await backfillUserWorkoutLoads(worker, storage, user.userId);
    expect(await loadOf(older)).toMatchObject({ load: 100, method: 'srpe_if', date: first });
    expect(await loadOf(newer)).toMatchObject({ load: 100, method: 'srpe_if', date: second });
    const series = await seriesOf(user);
    expect(day(series, first).load).toBe(100);
    expect(day(series, second).load).toBe(100);
    const left = await admin.execute(
      sql`select (select count(*) from app.workout_load_backfill where user_id = ${user.userId})::int as markers,
                 (select count(*) from app.training_load_recompute where user_id = ${user.userId})::int as requests`,
    );
    expect(left.rows[0]).toEqual({ markers: 0, requests: 0 });
  });

  it('rewrites an activity-only series an older worker left although every workout load is current', async () => {
    const user = await newUser();
    const date = daysAgo(3);
    await push(user, 'workout', randomUUID(), workout(date));
    // The new API wrote a current load and a request; the old worker drained it and wrote the series without workouts.
    await recompute(user);
    await admin.execute(sql`update app.daily_training_load set load = 0, ctl = 0, atl = 0, tsb = 0
                            where user_id = ${user.userId}`);
    await admin.execute(sql`insert into app.workout_load_backfill (user_id) values (${user.userId})`);

    await backfillUserWorkoutLoads(worker, storage, user.userId);
    expect(day(await seriesOf(user), date).load).toBe(100);
  });

  it('re-marks users with a missing or stale workout load after the backfill, idempotently (catch-up migration)', async () => {
    const [missing, stale, deleted, current] = [await newUser(), await newUser(), await newUser(), await newUser()];
    const [missingId, staleId, deletedId, currentId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const date = daysAgo(4);
    for (const [user, id] of [
      [missing, missingId],
      [stale, staleId],
      [deleted, deletedId],
      [current, currentId],
    ] as const) {
      await push(user, 'workout', id, workout(date));
      await recompute(user);
    }
    // Saved or changed by the old API after the worker had worked these users' markers; the old worker then wrote a
    // series without the missing workout.
    await admin.execute(sql`delete from app.workout_load where workout_id = ${missingId}`);
    await admin.execute(sql`update app.daily_training_load set load = 0, ctl = 0, atl = 0, tsb = 0
                            where user_id = ${missing.userId}`);
    await admin.execute(sql`update app.workout_load set workout_version = workout_version - 1, load_value = 1
                            where workout_id = ${staleId}`);
    // Deleted by the old API: a tombstone (its load row stays and is ignored, as with the new API), but the series
    // still counts it and no recompute request is left.
    expect((await http(app).delete(`/v1/workouts/${deletedId}`).set('authorization', bearer(deleted))).status).toBe(
      204,
    );
    await admin.execute(sql`delete from app.training_load_recompute where user_id = ${deleted.userId}`);
    expect(day(await seriesOf(deleted), date).load).toBe(100);

    const migration = await readFile(
      new URL('../../../supabase/migrations/20261206210000_workout_load_catch_up.sql', import.meta.url),
      'utf8',
    );
    const ours = [missing.userId, stale.userId, deleted.userId, current.userId];
    // The migration is global: run it twice in a transaction that is rolled back, so other users of the shared
    // stack get no markers.
    const marked = await admin
      .transaction(async (tx) => {
        await tx.execute(sql.raw(migration));
        await tx.execute(sql.raw(migration));
        const { rows } = await tx.execute<{ user_id: string }>(
          sql`select user_id from app.workout_load_backfill where user_id in (${sql.join(ours, sql`, `)})`,
        );
        throw new Rollback(rows.map((row) => row.user_id));
      })
      .catch((error: unknown) => {
        if (error instanceof Rollback) return error.marked;
        throw error;
      });
    expect(marked.toSorted()).toEqual([missing.userId, stale.userId, deleted.userId].toSorted());

    for (const userId of marked) {
      await admin.execute(sql`insert into app.workout_load_backfill (user_id) values (${userId})`);
      await backfillUserWorkoutLoads(worker, storage, userId);
    }
    expect(await loadOf(missingId)).toMatchObject({ load: 100, method: 'srpe_if', date });
    expect(await loadOf(staleId)).toMatchObject({ load: 100, version: '1', date });
    expect(day(await seriesOf(missing), date).load).toBe(100);
    expect(day(await seriesOf(stale), date).load).toBe(100);
    expect(day(await seriesOf(deleted), date)).toMatchObject({ load: 0, ctl: 0, atl: 0 });
  });

  it('clears the old day of a first workout the old API moved later when working the marker', async () => {
    const user = await newUser();
    const id = randomUUID();
    const [first, later] = [daysAgo(5), daysAgo(2)];
    await push(user, 'workout', id, workout(first));
    await recompute(user);
    expect(day(await seriesOf(user), first).load).toBe(100);
    // Moved by the old API: a new version on a later day, but the load still on the old day and no recompute request.
    await push(user, 'workout', id, workout(later), 1);
    await admin.execute(sql`update app.workout_load set local_date = ${first}::date, workout_version = 1
                            where workout_id = ${id}`);
    await admin.execute(sql`delete from app.training_load_recompute where user_id = ${user.userId}`);
    await admin.execute(sql`insert into app.workout_load_backfill (user_id) values (${user.userId})`);

    await backfillUserWorkoutLoads(worker, storage, user.userId);
    expect(await loadOf(id)).toMatchObject({ load: 100, version: '2', date: later });
    const series = await seriesOf(user);
    expect(day(series, first)).toMatchObject({ load: 0, ctl: 0, atl: 0 });
    const expected = dailyLoadSeries([strength(later, 100)], { from: first, to: series.at(-1)!.date });
    expect(series.map((d) => [d.date, d.load])).toEqual(expected.map((d) => [d.date, d.load]));
    expect(day(series, later).ctl).toBeCloseTo(expected.find((d) => d.date === later)!.ctl);
  });

  it('only queues a request for the marker of a user without health-data consent, worked after a new grant', async () => {
    const user = await newUser();
    const date = daysAgo(2);
    const id = randomUUID();
    await push(user, 'workout', id, workout(date));
    await admin.execute(sql`delete from app.workout_load where workout_id = ${id}`);
    await admin.execute(sql`delete from app.training_load_recompute where user_id = ${user.userId}`);
    await admin.execute(sql`insert into app.workout_load_backfill (user_id) values (${user.userId})`);
    const consent = (body: object) =>
      http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect((await consent({ granted: false, source: 'web' })).status).toBe(200);

    await backfillUserWorkoutLoads(worker, storage, user.userId);
    expect(await loadOf(id)).toBeUndefined();
    const left = await admin.execute(
      sql`select (select count(*) from app.workout_load_backfill where user_id = ${user.userId})::int as markers,
                 (select from_date::text from app.training_load_recompute where user_id = ${user.userId}) as "from"`,
    );
    expect(left.rows[0]).toEqual({ markers: 0, from: '-infinity' });

    const grant = { granted: true, consentVersion: consentVersions.health_data, source: 'web' };
    expect((await consent(grant)).status).toBe(200);
    expect(await recomputeConsentedUserLoad(worker, storage, user.userId)).toBe(true);
    expect(await loadOf(id)).toMatchObject({ load: 100, date });
    expect(day(await seriesOf(user), date).load).toBe(100);
  });
});
