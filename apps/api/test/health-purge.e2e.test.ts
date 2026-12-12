// Health-data purge after a withdrawn consent (issue #212, task G1.3) against the LOCAL Supabase stack and the
// privacy log's local stand-in: the worker purges only after 30 days without a grant, logs the purge before it
// deletes, and fails closed without the log; the privacy-log replay brings a restored database and Storage back to the
// purged state, also when the purge's event predates the backup, and keeps what a later grant brought in.
import { randomUUID } from 'node:crypto';

import { consentVersions } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { STREAM_BUCKET } from '../src/activities/streams.js';
import { IMPORT_BUCKET } from '../src/activity-import/activity-imports.controller.js';
import { MEAL_PHOTO_BUCKET } from '../src/ai/nutrition/recognition.js';
import { authUserDeleter } from '../src/account-deletion/auth-admin.js';
import { HEALTH_DATA_BUCKETS, purgeHealthData, runHealthDataPurges } from '../src/consent/health-purge.js';
import { type PrivacyLog, postgresPrivacyLog } from '../src/privacy-log/log.js';
import { replayPrivacyLog } from '../src/privacy-log/replay.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { seedActivity, seedDiary, seedStrength, seedThresholds } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';

const auth = localAuth();
if (auth === undefined) console.warn('[skipped] local Supabase is not running: health purge e2e tests need `db:start`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

it('names every bucket that holds health data', () => {
  expect([...HEALTH_DATA_BUCKETS].sort()).toEqual([STREAM_BUCKET, IMPORT_BUCKET, MEAL_PHOTO_BUCKET].sort());
});

describe.skipIf(auth === undefined)('health-data purge (e2e, local Supabase)', () => {
  let admin: Database;
  let api: Database;
  let worker: Database;
  let storage: Storage;
  let standIn: StandIn;
  let log: PrivacyLog;
  const users: string[] = [];

  beforeAll(async () => {
    const projectUrl = auth!.issuer.replace(/\/auth\/v1$/, '');
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    api = createDatabase({ connectionString: LOCAL_POOLER_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    storage = supabaseStorage(projectUrl, auth!.secretKey);
  });

  beforeEach(async () => {
    await log?.close();
    await standIn?.drop();
    standIn = await privacyLogStandIn();
    log = postgresPrivacyLog(standIn.url);
  });

  afterAll(async () => {
    await log?.close();
    await standIn?.drop();
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.allSettled(users.map((userId) => deleteUserObjects(storage, userId)));
    await Promise.all([admin.$client.end(), api.$client.end(), worker.$client.end()]);
  });

  const deps = () => ({ db: worker, storage });
  const run = (overrides: { log?: PrivacyLog | 'disabled' } = {}) =>
    runHealthDataPurges(
      { ...deps(), log: overrides.log ?? log },
      (error) => {
        throw error;
      },
      1000,
    );

  /** A user with a profile and a height whose health-data consent was granted and, `withdrawnDaysAgo` ago, withdrawn. */
  async function withdrawnUser(withdrawnDaysAgo: number | null): Promise<string> {
    const { userId } = await newUser(auth!);
    users.push(userId);
    await admin.execute(sql`insert into app.profiles (user_id, height_cm) values (${userId}, 181)`);
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.granted_at', (now() - interval '90 days')::text, true)`);
      await tx.execute(
        sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
            values (${userId}, 'health_data', ${consentVersions.health_data}, 'web')`,
      );
      if (withdrawnDaysAgo === null) return;
      await tx.execute(
        sql`select set_config('app.revoked_at', (now() - make_interval(days => ${withdrawnDaysAgo}))::text, true)`,
      );
      await tx.execute(
        sql`update app.consents set revoked_at = now(), revoked_source = 'web' where user_id = ${userId}`,
      );
    });
    return userId;
  }

  /** Health data in every kind of table, objects in every health bucket, and data that isn't health data. */
  async function seedHealthData(userId: string, tag = 'a'): Promise<void> {
    await seedActivity(admin, userId);
    await seedStrength(admin, userId);
    await seedDiary(admin, userId);
    if (tag === 'a') await seedThresholds(admin, userId);
    for (const bucket of HEALTH_DATA_BUCKETS)
      await storage.upload(bucket, `${userId}/${tag}-${randomUUID()}`, new Uint8Array([1]), 'image/jpeg');
    await storage.upload('exports', `${userId}/${tag}.zip`, new Uint8Array([1]), 'application/zip');
  }

  async function counts(userId: string) {
    const { rows } = await admin.execute<Record<string, number | null>>(
      sql`select
            (select count(*)::int from app.activities where user_id = ${userId}) as activities,
            (select count(*)::int from app.activity_streams where user_id = ${userId}) as streams,
            (select count(*)::int from app.vo2max_readings where user_id = ${userId}) as vo2max,
            (select count(*)::int from app.body_metrics where user_id = ${userId}) as body,
            (select count(*)::int from app.workouts where user_id = ${userId}) as workouts,
            (select count(*)::int from app.workout_sets where user_id = ${userId}) as sets,
            (select count(*)::int from app.diary_entries where user_id = ${userId}) as diary,
            (select count(*)::int from app.water_entries where user_id = ${userId}) as water,
            (select count(*)::int from app.ai_recognitions where user_id = ${userId}) as recognitions,
            (select count(*)::int from app.overall_analyses where user_id = ${userId}) as overall,
            (select count(*)::int from app.user_thresholds where user_id = ${userId}) as thresholds,
            (select count(*)::int from app.nutrition_goals where user_id = ${userId}) as goals,
            (select count(*)::int from app.daily_active_energy where user_id = ${userId}) as energy,
            (select count(*)::int from app.medication_periods where user_id = ${userId}) as medication,
            (select count(*)::int from app.daily_training_load where user_id = ${userId}) as load,
            (select count(*)::int from app.custom_foods where user_id = ${userId}) as custom_foods,
            (select count(*)::int from app.routines where user_id = ${userId}) as routines,
            (select count(*)::int from app.consents where user_id = ${userId}) as consents,
            (select count(*)::int from app.ai_usage where user_id = ${userId}) as ai_usage,
            (select height_cm from app.profiles where user_id = ${userId}) as height`,
    );
    const objects: Record<string, number> = {};
    for (const bucket of [...HEALTH_DATA_BUCKETS, 'exports'])
      objects[bucket] = (await storage.listObjects(bucket, userId)).length;
    return { ...rows[0], objects };
  }

  const PURGED = {
    activities: 0,
    streams: 0,
    vo2max: 0,
    body: 0,
    workouts: 0,
    sets: 0,
    diary: 0,
    water: 0,
    recognitions: 0,
    overall: 0,
    thresholds: 0,
    goals: 0,
    energy: 0,
    medication: 0,
    load: 0,
    height: null,
    // Not health data: kept.
    custom_foods: 1,
    routines: 1,
    consents: 1,
    ai_usage: 1,
    objects: { 'activity-streams': 0, 'activity-files': 0, 'meal-photos': 0, exports: 1 },
  };

  const purgeEvents = async (userId: string) => {
    const events: string[] = [];
    for await (const event of log.events())
      if (event.type === 'health_data_purge' && event.userId === userId) events.push(event.before);
    return events;
  };

  it('purges health data 30 days after the withdrawal, logged first, once', async () => {
    const userId = await withdrawnUser(31);
    await seedHealthData(userId);
    const { rows: feed } = await admin.execute<{ last_seq: string }>(
      sql`select last_seq from app.sync_state where user_id = ${userId}`,
    );

    expect((await run()).purged).toBeGreaterThanOrEqual(1);
    expect(await counts(userId)).toEqual(PURGED);
    const [before] = await purgeEvents(userId);
    expect(before).toBeDefined();
    const { rows } = await admin.execute<{ removed: boolean; before: string; last_seq: string; purged_seq: string }>(
      sql`select h.objects_removed_at is not null as removed, h.purged_before = ${before}::timestamptz as before,
                 s.last_seq, s.purged_seq
          from app.health_data_purges h join app.sync_state s using (user_id) where h.user_id = ${userId}`,
    );
    // Every pull cursor issued before the purge expires: the purge mark is past every sequence number handed out.
    expect(rows).toEqual([
      { removed: true, before: true, last_seq: rows[0]!.purged_seq, purged_seq: rows[0]!.purged_seq },
    ]);
    expect(Number(rows[0]!.purged_seq)).toBeGreaterThan(Number(feed[0]!.last_seq));

    // Not due again until a new withdrawal.
    await run();
    expect(await purgeEvents(userId)).toHaveLength(1);
  });

  it.each([
    ['withdrawn 29 days ago', 29],
    ['still granted', null],
  ])('purges nothing %s', async (_, days) => {
    const userId = await withdrawnUser(days);
    await seedHealthData(userId);
    const before = await counts(userId);
    await run();
    expect(await counts(userId)).toEqual(before);
    expect(await purgeEvents(userId)).toEqual([]);
  });

  it('purges nothing after a new grant, and nothing without the log (failing closed)', async () => {
    const regranted = await withdrawnUser(40);
    await admin.execute(
      sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
          values (${regranted}, 'health_data', ${consentVersions.health_data}, 'ios')`,
    );
    await seedHealthData(regranted);
    const unlogged = await withdrawnUser(40);
    await seedHealthData(unlogged);
    const kept = [await counts(regranted), await counts(unlogged)];

    const failing: PrivacyLog = { ...log, append: () => Promise.reject(new Error('log down')) };
    const errors: unknown[] = [];
    await runHealthDataPurges({ ...deps(), log: failing }, (error) => errors.push(error), 1000);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect([await counts(regranted), await counts(unlogged)]).toEqual(kept);
    expect(await purgeEvents(unlogged)).toEqual([]);
    // The database refuses a direct purge as well while a grant is active.
    expect(await purgeHealthData(deps(), regranted, new Date().toISOString())).toBe(false);
  });

  it('replays a purge whose event predates the backup, twice without change', async () => {
    const userId = await withdrawnUser(35);
    await seedHealthData(userId);
    // The worker logged the purge, then stopped before its transaction committed; the backup is taken now, with the
    // data and objects still there. Replay of the restored system completes the purge.
    const { rows } = await admin.execute<{ at: string }>(
      sql`select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    );
    await log.append({ type: 'health_data_purge', userId, before: rows[0]!.at });

    const summary = await replayPrivacyLog(log, {
      api,
      purge: {
        db: worker,
        deleteAuthUser: authUserDeleter(auth!.issuer.replace(/\/auth\/v1$/, ''), auth!.secretKey),
        deleteObjects: (id) => deleteUserObjects(storage, id),
        revokeAppleToken: () => Promise.resolve(),
      },
      purgeHealthData: (id, before) => purgeHealthData(deps(), id, before),
    });
    expect(summary).toMatchObject({ purges: 1, refusedPurges: 0 });
    expect(await counts(userId)).toEqual(PURGED);

    await replayPrivacyLog(log, {
      api,
      purge: {
        db: worker,
        deleteAuthUser: () => Promise.resolve(),
        deleteObjects: () => Promise.resolve(),
        revokeAppleToken: () => Promise.resolve(),
      },
      purgeHealthData: (id, before) => purgeHealthData(deps(), id, before),
    });
    expect(await counts(userId)).toEqual(PURGED);
  });

  it('removes data a restore brought back but keeps what a later grant added', async () => {
    const userId = await withdrawnUser(45);
    // Restored from before the purge: the old health data and objects.
    await seedHealthData(userId);
    // The purge ran after the backup (its event is all that's left of it)...
    const { rows } = await admin.execute<{ at: string }>(
      sql`select to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    );
    await log.append({ type: 'health_data_purge', userId, before: rows[0]!.at });
    // ...and later the user granted again and recorded new data (here: also in the restored database, as a newer
    // backup or PITR would hold it).
    await new Promise((resolve) => setTimeout(resolve, 20));
    await admin.execute(
      sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
          values (${userId}, 'health_data', ${consentVersions.health_data}, 'ios')`,
    );
    await seedActivity(admin, userId);
    await storage.upload(STREAM_BUCKET, `${userId}/new`, new Uint8Array([1]), 'image/jpeg');

    expect(await purgeHealthData(deps(), userId, rows[0]!.at)).toBe(true);
    expect(await counts(userId)).toMatchObject({
      activities: 1,
      streams: 1,
      vo2max: 1,
      body: 1,
      workouts: 0,
      diary: 0,
      thresholds: 0,
      // A grant after the cutoff exists: the height may have been entered again.
      height: 181,
      objects: { 'activity-streams': 1, 'activity-files': 0, 'meal-photos': 0, exports: 1 },
    });
    expect(await storage.listObjects(STREAM_BUCKET, userId)).toEqual([`${userId}/new`]);
  });
});
