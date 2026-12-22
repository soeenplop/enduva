// Personal records (`GET /v1/activities/records`) and HR zone distribution (`GET /v1/activities/:id`) against the
// LOCAL Supabase stack: stream best efforts, summary records, deleted-activity exclusion, sport filtering,
// cross-tenant isolation, no records after a consent withdrawal, revoked account 401, and HR zone boundary bases.
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import {
  Activity,
  type ActivityData,
  consentVersions,
  PersonalRecordList,
  Problem,
  STREAM_FORMAT,
  SyncPushResponse,
} from '@enduva/contracts';
import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import { bestEffortForDistance } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PREVIEW_POINTS } from '../src/activities/streams.js';
import { personalRecords, recordQuery } from '../src/ai/context/history.js';
import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { activityData } from './activity-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  WORKER_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: personal records e2e tests need `db:start` + `db:reset`');

/** Builds a gzipped 1 Hz distance + optional HR stream covering `distanceM` at steady speed `speedMps`. */
function steadyStream(distanceM: number, speedMps: number, hrAt?: (t: number) => number) {
  const durationS = Math.round(distanceM / speedMps);
  const step = Math.max(1, Math.ceil(durationS / 400));
  const time: number[] = [];
  const distance: number[] = [];
  const heartRate: number[] | undefined = hrAt ? [] : undefined;
  for (let t = 0; t < durationS; t += step) {
    time.push(t);
    distance.push(t * speedMps);
    if (heartRate) heartRate.push(hrAt!(t));
  }
  time.push(durationS);
  distance.push(distanceM);
  if (heartRate) heartRate.push(hrAt!(durationS));
  return gzipSync(JSON.stringify({ format: STREAM_FORMAT, time, distance, ...(heartRate ? { heartRate } : {}) }));
}

/** Builds a 1 Hz stream with piecewise-constant speed segments `[durationS, speedMps]`. */
function piecewiseStream(segments: readonly (readonly [number, number])[]) {
  const time: number[] = [0];
  const distance: number[] = [0];
  let t = 0;
  let d = 0;
  for (const [durationS, speedMps] of segments) {
    for (let s = 0; s < durationS; s++) {
      t += 1;
      d += speedMps;
      time.push(t);
      distance.push(d);
    }
  }
  return { format: STREAM_FORMAT, time, distance };
}

/** Builds a 1 Hz GPS-only stream (heading due north) with piecewise-constant speed segments `[durationS, speedMps]`. */
function piecewiseGpsStream(segments: readonly (readonly [number, number])[]) {
  const time: number[] = [0];
  const lat: number[] = [52.5];
  const lng: number[] = [13.4];
  let t = 0;
  let d = 0;
  for (const [durationS, speedMps] of segments) {
    for (let s = 0; s < durationS; s++) {
      t += 1;
      d += speedMps;
      time.push(t);
      lat.push(52.5 + d / 111_195);
      lng.push(13.4);
    }
  }
  return { format: STREAM_FORMAT, time, lat, lng };
}

describe.skipIf(auth === undefined)('personal records & HR zones (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let appNoStorage: NestExpressApplication;
  let admin: Database;
  let storage: Storage;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    const supabaseUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    app = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: supabaseUrl,
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
    );
    appNoStorage = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    storage = supabaseStorage(supabaseUrl, auth.secretKey);
  });

  afterAll(async () => {
    await app?.close();
    await appNoStorage?.close();
    for (const userId of created) await deleteUserObjects(storage, userId).catch(() => undefined);
    await Promise.allSettled(created.map((userId) => removeTestUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;

  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  }

  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }

  async function seed(user: Session, payload: ActivityData): Promise<string> {
    const id = randomUUID();
    const res = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({ mutations: [{ mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload }] });
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
    return id;
  }

  async function uploadStream(user: Session, activityId: string, body: Buffer) {
    const res = await http(app)
      .put(`/v1/activities/${activityId}/streams`)
      .set('authorization', bearer(user))
      .set('content-type', 'application/gzip')
      .send(body);
    expect(res.status).toBe(200);
  }

  it('computes stream best efforts and summary records, filters by sport, excludes deleted activities and isolates tenants', async () => {
    const alice = await newUser();
    const bob = await newUser();

    // Empty initially.
    const emptyRes = await http(app).get('/v1/activities/records').set('authorization', bearer(alice));
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.headers['cache-control']).toBe('no-store');
    expect(PersonalRecordList.parse(emptyRes.body).records).toEqual([]);

    // 1. Alice's fast 5 km run with stream (4 m/s -> 1 km in 250 s, 5 km in 1250 s).
    const fastRunId = await seed(
      alice,
      activityData({
        sport: 'run',
        startedAt: '2026-10-01T08:00:00.000Z',
        durationS: 1250,
        distanceM: 5_000,
        elevationGainM: 45,
        title: 'Fast 5k',
      }),
    );
    await uploadStream(alice, fastRunId, steadyStream(5_000, 4));

    // 2. Alice's longer trail run without stream (summary-level records only).
    const longRunId = await seed(
      alice,
      activityData({
        sport: 'run',
        startedAt: '2026-10-05T08:00:00.000Z',
        durationS: 5400,
        distanceM: 16_000,
        elevationGainM: 380,
        title: 'Long trail run',
      }),
    );

    // 3. Alice's 25 km ride with stream (10 m/s -> 20 km in 2000 s).
    const rideId = await seed(
      alice,
      activityData({
        sport: 'ride',
        startedAt: '2026-10-06T09:00:00.000Z',
        durationS: 2500,
        distanceM: 25_000,
        elevationGainM: 210,
        title: 'Morning ride',
      }),
    );
    await uploadStream(alice, rideId, steadyStream(25_000, 10));

    // 4. Alice's pool swim with 500 m stream (1 m/s -> 400 m in 400 s).
    const swimId = await seed(
      alice,
      activityData({
        sport: 'swim_pool',
        startedAt: '2026-10-07T07:00:00.000Z',
        durationS: 500,
        distanceM: 500,
        elevationGainM: null,
        title: 'Pool intervals',
      }),
    );
    await uploadStream(alice, swimId, steadyStream(500, 1));

    // 5. Bob's activity must never leak into Alice's records (and vice versa).
    await seed(
      bob,
      activityData({
        sport: 'run',
        startedAt: '2026-10-02T08:00:00.000Z',
        durationS: 9000,
        distanceM: 45_000,
        elevationGainM: 2000,
        title: 'Bob ultra',
      }),
    );

    const allRes = await http(app).get('/v1/activities/records').set('authorization', bearer(alice));
    expect(allRes.status).toBe(200);
    const { records } = PersonalRecordList.parse(allRes.body);

    const find = (sport: string, category: string) => records.find((r) => r.sport === sport && r.category === category);

    expect(find('run', 'best_1k')).toMatchObject({
      activityId: fastRunId,
      value: 250,
      unit: 'seconds',
      distanceM: 1000,
    });
    expect(find('run', 'best_5k')).toMatchObject({
      activityId: fastRunId,
      value: 1250,
      unit: 'seconds',
      distanceM: 5000,
    });
    expect(find('run', 'longest_distance')).toMatchObject({ activityId: longRunId, value: 16_000, unit: 'metres' });
    expect(find('run', 'longest_duration')).toMatchObject({ activityId: longRunId, value: 5400, unit: 'seconds' });
    expect(find('run', 'highest_elevation_gain')).toMatchObject({ activityId: longRunId, value: 380, unit: 'metres' });
    expect(find('ride', 'best_20k')).toMatchObject({
      activityId: rideId,
      value: 2000,
      unit: 'seconds',
      distanceM: 20_000,
    });
    expect(find('swim_pool', 'best_400m')).toMatchObject({
      activityId: swimId,
      value: 400,
      unit: 'seconds',
      distanceM: 400,
    });
    expect(find('swim_pool', 'highest_elevation_gain')).toBeUndefined();

    // Sport filter & validation.
    const runsOnly = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(alice))).body,
    );
    expect(runsOnly.records.every((r) => r.sport === 'run')).toBe(true);
    expect(runsOnly.records.length).toBe(5);

    const badSport = await http(app)
      .get('/v1/activities/records')
      .query({ sport: 'invalid_sport' })
      .set('authorization', bearer(alice));
    expect(badSport.status).toBe(400);
    expect(Problem.parse(badSport.body).code).toBe('bad_request');

    // Cross-tenant isolation: Bob only sees Bob's records.
    const bobRecords = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').set('authorization', bearer(bob))).body,
    );
    expect(bobRecords.records.every((r) => r.activityTitle === 'Bob ultra')).toBe(true);

    // Deleting Alice's long run removes it from records and promotes Fast 5k for run summary records.
    expect((await http(app).delete(`/v1/activities/${longRunId}`).set('authorization', bearer(alice))).status).toBe(
      204,
    );
    const afterDelete = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(alice))).body,
    );
    expect(afterDelete.records.find((r) => r.category === 'longest_distance')?.activityId).toBe(fastRunId);

    // After a withdrawal only export and deletion stay available (02-architecture → health-data consent): no records.
    await setConsent(alice, false);
    const afterWithdraw = await http(app).get('/v1/activities/records').set('authorization', bearer(alice));
    expect(afterWithdraw.status).toBe(403);
    expect(Problem.parse(afterWithdraw.body).code).toBe('consent_required');

    // Account deletion revokes access immediately (401 device_revoked).
    const delAccount = await http(app)
      .delete('/v1/me')
      .set('authorization', bearer(alice))
      .send({ confirmation: 'DELETE' });
    expect(delAccount.status).toBe(202);
    const afterAccountDelete = await http(app).get('/v1/activities/records').set('authorization', bearer(alice));
    expect(afterAccountDelete.status).toBe(401);
    expect(Problem.parse(afterAccountDelete.body).code).toBe('device_revoked');
  });

  it('keeps the AI context records in step with stream uploads, replacements, sport changes and deletions (#525)', async () => {
    const user = await newUser();
    const worker = createDatabase({ connectionString: WORKER_URL, max: 1 });
    const records = (sport: string, before = '2026-12-01T00:00:00.000Z') =>
      withWorkerTx(worker, user.userId, (tx) => personalRecords(tx, { before, sport }));
    const run = (startedAt: string, sport: ActivityData['sport'] = 'run') =>
      activityData({ sport, startedAt, durationS: 1500, distanceM: 5_000, elevationGainM: null, title: null });
    try {
      // A 4 m/s run (1 km in 250 s, 5 km in 1250 s) and a slower 2.5 m/s one later.
      const fastId = await seed(user, run('2026-10-01T08:00:00.000Z'));
      await uploadStream(user, fastId, steadyStream(5_000, 4));
      const slowId = await seed(user, run('2026-10-10T08:00:00.000Z'));
      await uploadStream(user, slowId, steadyStream(5_000, 2.5));
      expect(await records('run')).toEqual([
        { distanceM: 1_000, seconds: 250, daysAgo: 60 },
        { distanceM: 5_000, seconds: 1250, daysAgo: 60 },
      ]);
      // Only activities before `before` count.
      expect(await records('run', '2026-10-05T00:00:00.000Z')).toEqual([
        { distanceM: 1_000, seconds: 250, daysAgo: 3 },
        { distanceM: 5_000, seconds: 1250, daysAgo: 3 },
      ]);
      expect(await records('run', '2026-09-01T00:00:00.000Z')).toBeUndefined();

      // A replaced stream replaces its efforts: the later run becomes the record.
      await uploadStream(user, slowId, steadyStream(5_000, 5));
      expect(await records('run')).toEqual([
        { distanceM: 1_000, seconds: 200, daysAgo: 51 },
        { distanceM: 5_000, seconds: 1000, daysAgo: 51 },
      ]);

      // A sport change moves the efforts along.
      const [current] = (
        await admin.execute<{ version: string }>(sql`select version::text from app.activities where id = ${slowId}`)
      ).rows;
      const change = await http(app)
        .post('/v1/sync/push')
        .set('authorization', bearer(user))
        .send({
          mutations: [
            {
              mutationId: randomUUID(),
              entity: 'activity',
              entityId: slowId,
              op: 'upsert',
              baseVersion: Number(current!.version),
              payload: run('2026-10-10T08:00:00.000Z', 'hike'),
            },
          ],
        });
      expect(SyncPushResponse.parse(change.body).results[0]!.status).toBe('applied');
      const [moved] = (
        await admin.execute<{ sport: string }>(
          sql`select distinct sport from app.activity_best_efforts where activity_id = ${slowId}`,
        )
      ).rows;
      expect(moved).toEqual({ sport: 'hike' });
      expect(await records('run')).toEqual([
        { distanceM: 1_000, seconds: 250, daysAgo: 60 },
        { distanceM: 5_000, seconds: 1250, daysAgo: 60 },
      ]);

      // A deleted activity no longer counts.
      expect((await http(app).delete(`/v1/activities/${fastId}`).set('authorization', bearer(user))).status).toBe(204);
      expect(await records('run')).toBeUndefined();
    } finally {
      await worker.$client.end();
    }
  });

  it('computes HR zone distribution on activity detail across observed, estimated, max HR and HRR bases', async () => {
    const user = await newUser();
    const activityId = await seed(
      user,
      activityData({
        sport: 'run',
        startedAt: '2026-11-15T10:00:00.000Z',
        durationS: 100,
        distanceM: 400,
        avgHeartRate: 155,
        maxHeartRate: 185,
      }),
    );

    // Without a stream, heartRateZones is absent.
    const noStream = Activity.parse(
      (await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(user))).body,
    );
    expect(noStream.heartRateZones).toBeUndefined();

    // Upload stream with 100 s of HR (first 50 s at 135 bpm, next 50 s at 180 bpm).
    const hrStream = gzipSync(
      JSON.stringify({
        format: STREAM_FORMAT,
        time: Array.from({ length: 101 }, (_, i) => i),
        heartRate: Array.from({ length: 101 }, (_, i) => (i < 50 ? 135 : 180)),
      }),
    );
    await uploadStream(user, activityId, hrStream);

    // 1. No thresholds and no birthDate -> observed_max_hr (estimated, hrMax = 180).
    const observedRes = await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(user));
    expect(observedRes.status).toBe(200);
    const observed = Activity.parse(observedRes.body);
    expect(observed.heartRateZones).toMatchObject({
      basis: 'observed_max_hr',
      isEstimate: true,
      hrMax: 180,
      hrRest: null,
      totalSeconds: 100,
    });
    expect(observed.heartRateZones?.zones).toHaveLength(5);

    // 2. Setting user hrMax=200 (no hrRest) -> max_hr (not estimated).
    const setMax = await http(app)
      .put('/v1/me/thresholds/2026-11-01')
      .set('authorization', bearer(user))
      .send({ hrMax: 200 });
    expect(setMax.status).toBe(200);

    const maxHrRes = await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(user));
    const maxHr = Activity.parse(maxHrRes.body);
    expect(maxHr.heartRateZones).toMatchObject({
      basis: 'max_hr',
      isEstimate: false,
      hrMax: 200,
      hrRest: null,
      totalSeconds: 100,
    });
    // 135 bpm -> Z2 [120, 140), 180 bpm -> Z5 >= 180.
    expect(maxHr.heartRateZones?.zones.map((z) => z.seconds)).toEqual([0, 50, 0, 0, 50]);

    // 3. Setting both hrMax=200 and hrRest=50 -> hr_reserve (Karvonen, not estimated).
    const setHrr = await http(app)
      .put('/v1/me/thresholds/2026-11-01')
      .set('authorization', bearer(user))
      .send({ hrMax: 200, hrRest: 50 });
    expect(setHrr.status).toBe(200);

    const hrrRes = await http(app).get(`/v1/activities/${activityId}`).set('authorization', bearer(user));
    const hrr = Activity.parse(hrrRes.body);
    expect(hrr.heartRateZones).toMatchObject({
      basis: 'hr_reserve',
      isEstimate: false,
      hrMax: 200,
      hrRest: 50,
      totalSeconds: 100,
    });
    // Karvonen boundaries: [140, 155, 170, 185] -> 135 bpm in Z1 (50 s), 180 bpm in Z4 (50 s).
    expect(hrr.heartRateZones?.zones.map((z) => z.seconds)).toEqual([50, 0, 0, 50, 0]);

    // 4. PATCH preserves ETag contract and returns heartRateZones consistently.
    const etag = hrrRes.headers['etag'] as string;
    const patched = await http(app)
      .patch(`/v1/activities/${activityId}`)
      .set('authorization', bearer(user))
      .set('if-match', etag)
      .send({ title: 'Renamed HR run' });
    expect(patched.status).toBe(200);
    expect(Activity.parse(patched.body).heartRateZones?.basis).toBe('hr_reserve');

    // 5. Without Storage configured, detail still succeeds and omits heartRateZones (never fabricates from preview).
    const noStorageRes = await http(appNoStorage)
      .get(`/v1/activities/${activityId}`)
      .set('authorization', bearer(user));
    expect(noStorageRes.status).toBe(200);
    const noStorageBody = Activity.parse(noStorageRes.body);
    expect(noStorageBody.streams?.preview['heartRate']).toBeDefined();
    expect(noStorageBody.heartRateZones).toBeUndefined();
  });

  it('persists full-stream best efforts across pauses (>500 samples), GPS-only streams, stream replacement, and legacy null rows', async () => {
    const user = await newUser();

    // 1. Long stream (> PREVIEW_POINTS = 500 samples) with a 120 s pause right before a 200 s 1 km surge.
    const longPauseStream = piecewiseStream([
      [400, 2.5],
      [120, 0],
      [200, 5.0],
      [480, 2.5],
    ]);
    expect(longPauseStream.time.length).toBeGreaterThan(PREVIEW_POINTS);
    const exact1k = bestEffortForDistance(longPauseStream, 1_000)!;

    const pauseRunId = await seed(
      user,
      activityData({
        sport: 'run',
        startedAt: '2026-10-01T08:00:00.000Z',
        durationS: 1200,
        distanceM: 3200,
        title: 'Long stream with pause',
      }),
    );
    await uploadStream(user, pauseRunId, gzipSync(JSON.stringify(longPauseStream)));

    const afterPause = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(user))).body,
    );
    expect(afterPause.records.find((r) => r.category === 'best_1k')?.value).toBeCloseTo(exact1k.elapsedS, 6);

    // 2. Replace the stream revision with a slower steady stream (250 s/km) and verify stored best_efforts update.
    await uploadStream(user, pauseRunId, steadyStream(3200, 4.0));
    const afterReplace = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(user))).body,
    );
    expect(afterReplace.records.find((r) => r.category === 'best_1k')?.value).toBeCloseTo(250, 6);

    // 3. GPS-only stream (no distance channel) with fast 1 km surge straddling fixed 1 km split boundary (~200 s vs 300 s splits).
    const gpsRunId = await seed(
      user,
      activityData({
        sport: 'run',
        startedAt: '2026-10-02T08:00:00.000Z',
        durationS: 600,
        distanceM: 2000,
        title: 'GPS-only surge',
      }),
    );
    const gpsStream = piecewiseGpsStream([
      [200, 2.5],
      [200, 5.0],
      [200, 2.5],
    ]);
    await uploadStream(user, gpsRunId, gzipSync(JSON.stringify(gpsStream)));

    const afterGps = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(user))).body,
    );
    const gpsBest1k = afterGps.records.find((r) => r.category === 'best_1k');
    expect(gpsBest1k?.activityId).toBe(gpsRunId);
    expect(gpsBest1k!.value).toBeGreaterThan(195);
    expect(gpsBest1k!.value).toBeLessThan(205);

    // 4. Legacy pre-migration row (`best_efforts IS NULL`): falls back to opening the full stream from Storage.
    await admin.execute(sql`update app.activity_streams set best_efforts = null where activity_id = ${gpsRunId}`);
    const afterLegacyNull = PersonalRecordList.parse(
      (await http(app).get('/v1/activities/records').query({ sport: 'run' }).set('authorization', bearer(user))).body,
    );
    const legacyBest1k = afterLegacyNull.records.find((r) => r.category === 'best_1k');
    expect(legacyBest1k?.activityId).toBe(gpsRunId);
    expect(legacyBest1k!.value).toBeCloseTo(gpsBest1k!.value, 6);
  });
});

// This regression needs only the local application database. The normal e2e job also runs it.
it.skipIf(auth === undefined && !process.env['ENDUVA_DB_PORT'])(
  'bounds historical record seeks with 1,000 ties and 1,000 faster later efforts',
  async () => {
    const db = createDatabase({ connectionString: ADMIN_URL, max: 1 });
    const owner = randomUUID();
    const rollback = new Error('rollback fixture');
    try {
      await db
        .transaction(async (tx) => {
          await tx.execute(sql`set local time zone 'UTC'`);
          await tx.execute(sql`insert into app.profiles (user_id,display_name,locale,time_zone)
          values (${owner},'Test','en','UTC')`);
          await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner })}, true)`);
          await tx.execute(sql`insert into app.activities (id,user_id,sport,started_at,time_zone,duration_s,source)
          select gen_random_uuid(), ${owner}, 'run', '2000-01-01'::timestamptz + n * interval '1 day',
                 'UTC', 500, 'manual' from generate_series(-1000,999) n`);
          await tx.execute(sql`insert into app.activity_streams
          (activity_id,user_id,sample_count,duration_s,channels,preview,best_efforts)
          select id,user_id,2,500,'{}','{}',jsonb_build_array(jsonb_build_object('distanceM',1000,
            'elapsedS',case when started_at < '2000-01-01' then 300 else 200 end))
          from app.activities where user_id = ${owner} order by started_at desc`);
          await tx.execute(sql`set local role enduva_worker`);
          const scope = { sport: 'run', before: '2000-01-01T00:00:00Z' };
          const records = (before = scope.before) => personalRecords(tx, { ...scope, before });
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 300, daysAgo: 1000 }]);
          expect(await records('2000-01-01T00:00:00.000001Z')).toEqual([{ distanceM: 1000, seconds: 200, daysAgo: 0 }]);
          const { rows } = await tx.execute<{ 'QUERY PLAN': string }>(sql`explain (analyze, costs off)
          ${recordQuery(scope, [1000])}`);
          const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
          expect(plan).toMatch(/Index (Only )?Scan using activity_best_efforts_lookup_idx .*rows=0\.\d+ loops=8/);
          expect(plan).toMatch(/Index Cond: .*distance_m.*level.*bucket/);
          expect(plan).toContain('Index Searches: 8');
          await tx.execute(sql`set local role enduva_api`);
          await tx.execute(sql`update app.activities set deleted_at=now() where started_at='2000-01-01'`);
          expect(await records('2000-01-01T00:00:00.000001Z')).toEqual([
            { distanceM: 1000, seconds: 300, daysAgo: 1000 },
          ]);
          await tx.execute(sql`update app.activities set deleted_at=null, started_at='1999-12-31 23:59:59.999999Z'
                             where started_at='2000-01-01'`);
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 200, daysAgo: 0 }]);
          await tx.execute(sql`update app.activity_streams
            set best_efforts='[{"distanceM":1000,"elapsedS":180},{"elapsedS":"bad"},{"distanceM":1000,"elapsedS":0}]'
            where activity_id in (select id from app.activities where started_at='1999-12-31 23:59:59.999999Z')`);
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 180, daysAgo: 0 }]);
          await tx.execute(sql`update app.activities set sport='ride' where started_at='1999-12-31 23:59:59.999999Z'`);
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 300, daysAgo: 1000 }]);
          await tx.execute(sql`update app.activities set sport='run' where sport='ride'`);
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 180, daysAgo: 0 }]);
          await tx.execute(sql`reset role`);
          await tx.execute(sql`delete from app.activity_streams where activity_id in
          (select id from app.activities where user_id=${owner} and started_at='1999-12-31 23:59:59.999999Z')`);
          await tx.execute(sql`set local role enduva_worker`);
          expect(await records()).toEqual([{ distanceM: 1000, seconds: 300, daysAgo: 1000 }]);
          throw rollback;
        })
        .catch((error: unknown) => {
          if (error !== rollback) throw error;
        });
    } finally {
      await db.$client.end();
    }
  },
  30000,
);
