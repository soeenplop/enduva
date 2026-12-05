// VO2max (task 1.13) against the LOCAL Supabase stack: Apple Health readings through the sync push (each sample stored
// once), the estimate of a run on ingest, and the trend, where a device value always wins over an estimate.
import { randomUUID } from 'node:crypto';

import {
  type ActivityData,
  consentVersions,
  SyncPullResponse,
  SyncPushResponse,
  SyncSnapshotResponse,
  type Vo2maxReadingData,
  Vo2maxTrend,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import { estimateVo2max } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: VO2max e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

/** A run on 2026-11-20 (Berlin) that gets an estimate with HRmax 190 and resting HR 50. */
const run = (overrides: Partial<ActivityData> = {}) =>
  activityData({ startedAt: '2026-11-20T07:30:00.000Z', movingTimeS: 3000, avgHeartRate: 160, ...overrides });
const reading = (overrides: Partial<Vo2maxReadingData> = {}): Vo2maxReadingData => ({
  measuredAt: '2026-11-20T18:00:00.000Z',
  timeZone: 'Europe/Berlin',
  value: 51.3,
  source: 'apple_health',
  externalId: randomUUID().toUpperCase(),
  ...overrides,
});

describe.skipIf(auth === undefined)('VO2max (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await admin?.$client.end();
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (!consent) return session;
    const body = { granted: true, consentVersion: consentVersions.health_data, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(session)).send(body);
    expect(res.status).toBe(200);
    return session;
  }
  async function push(user: Session, entity: string, payload: unknown, entityId = randomUUID(), mutationId?: string) {
    const mutations = [{ mutationId: mutationId ?? randomUUID(), entity, entityId, op: 'upsert', payload }];
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results[0]!;
  }
  async function trend(user: Session, from = '2026-11-01', to = '2026-11-30') {
    const res = await http(app).get('/v1/vo2max').query({ from, to }).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return Vo2maxTrend.parse(res.body).days;
  }
  const readingRows = async (userId: string) =>
    (
      await admin.execute<{ value: number }>(
        sql`select value from app.vo2max_readings where user_id = ${userId} and deleted_at is null`,
      )
    ).rows;
  const estimateOf = async (activityId: string) =>
    (
      await admin.execute<{ value: number }>(
        sql`select value from app.vo2max_estimates where activity_id = ${activityId}`,
      )
    ).rows[0]?.value;
  async function withThresholds(user: Session) {
    const res = await http(app)
      .put('/v1/me/thresholds/2026-01-01')
      .set('authorization', bearer(user))
      .send({ hrMax: 190, hrRest: 50 });
    expect(res.status).toBe(200);
  }

  it('stores an Apple reading once, however often it is pushed', async () => {
    const user = await newUser();
    const data = reading();
    const id = randomUUID();
    const mutationId = randomUUID();
    expect((await push(user, 'vo2max_reading', data, id, mutationId)).status).toBe('applied');
    // The same delivery again, a new delivery of the same create, and the same sample under another id.
    expect(await push(user, 'vo2max_reading', data, id, mutationId)).toMatchObject({ duplicate: true });
    expect((await push(user, 'vo2max_reading', data, id)).status).toBe('conflict');
    expect(await push(user, 'vo2max_reading', data)).toMatchObject({
      status: 'rejected',
      reason: 'constraint_violation',
    });
    expect(await readingRows(user.userId)).toEqual([{ value: 51.3 }]);
  });

  it('estimates a run on ingest, and an estimate never replaces an Apple value', async () => {
    const user = await newUser();
    await withThresholds(user);
    const sameDay = (await push(user, 'activity', run())).record!.id;
    const otherDay = (await push(user, 'activity', run({ startedAt: '2026-11-22T07:30:00.000Z' }))).record!.id;
    const expected = estimateVo2max(
      { sport: 'run', durationS: 3600, movingTimeS: 3000, distanceM: 10_000, avgHeartRate: 160 },
      { hrMax: 190, hrRest: 50 },
    )!.value;
    expect(await estimateOf(sameDay)).toBe(expected);
    expect(await trend(user)).toEqual([
      { date: '2026-11-20', value: expected, source: 'estimate' },
      { date: '2026-11-22', value: expected, source: 'estimate' },
    ]);

    // An Apple value on the 20th takes the day; the estimate stays its own row and still fills the 22nd.
    await push(user, 'vo2max_reading', reading({ value: 47 }));
    await push(user, 'vo2max_reading', reading({ value: 48, measuredAt: '2026-11-20T20:00:00.000Z' }));
    expect(await trend(user)).toEqual([
      { date: '2026-11-20', value: 48, source: 'apple_health' },
      { date: '2026-11-22', value: expected, source: 'estimate' },
    ]);
    expect(await estimateOf(sameDay)).toBe(expected);
    expect(await readingRows(user.userId)).toHaveLength(2);

    // A run that no longer qualifies (now a ride) loses its estimate, and the day its value.
    const detail = await http(app).get(`/v1/activities/${otherDay}`).set('authorization', bearer(user));
    const res = await http(app)
      .patch(`/v1/activities/${otherDay}`)
      .set('authorization', bearer(user))
      .set('if-match', detail.headers['etag'] as string)
      .send({ sport: 'ride' });
    expect(res.status).toBe(200);
    expect(await estimateOf(otherDay)).toBeUndefined();
    expect(await trend(user)).toEqual([{ date: '2026-11-20', value: 48, source: 'apple_health' }]);
  });

  it('needs the health-data consent to read the trend or push a reading', async () => {
    const user = await newUser(false);
    const res = await http(app)
      .get('/v1/vo2max')
      .query({ from: '2026-11-01', to: '2026-11-30' })
      .set('authorization', bearer(user));
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
    expect(await push(user, 'vo2max_reading', reading())).toMatchObject({
      status: 'rejected',
      reason: 'consent_required',
    });
    expect(await readingRows(user.userId)).toEqual([]);
  });

  it('returns no live reading through sync while the consent is withdrawn, and all of it after a new grant', async () => {
    const user = await newUser();
    const id = randomUUID();
    const mutationId = randomUUID();
    const data = reading();
    expect((await push(user, 'vo2max_reading', data, id, mutationId)).status).toBe('applied');
    const setConsent = async (granted: boolean) => {
      const body = granted ? { granted, consentVersion: consentVersions.health_data, source: 'ios' } : { granted };
      const res = await http(app)
        .put('/v1/me/consents/health_data')
        .set('authorization', bearer(user))
        .send({ source: 'ios', ...body });
      expect(res.status).toBe(200);
    };
    const get = (path: string, query: Record<string, string> = {}) =>
      http(app).get(path).query(query).set('authorization', bearer(user));
    const readings = (records: readonly { entity: string; id: string }[]) =>
      records.filter((r) => r.entity === 'vo2max_reading').map((r) => r.id);
    await setConsent(false);

    const pulled = SyncPullResponse.parse((await get('/v1/sync/pull')).body);
    expect(readings(pulled.changes)).toEqual([]);
    const snapshot = SyncSnapshotResponse.parse((await get('/v1/sync/snapshot')).body);
    expect(readings(snapshot.records)).toEqual([]);
    // Nor do a duplicate delivery and a stale delete's conflict, which would otherwise echo the live row.
    expect((await push(user, 'vo2max_reading', data, id, mutationId)).record).toBeUndefined();
    const mutations = [
      { mutationId: randomUUID(), entity: 'vo2max_reading', entityId: id, op: 'delete', baseVersion: 9 },
    ];
    const stale = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    const [conflict] = SyncPushResponse.parse(stale.body).results;
    expect(conflict).toMatchObject({ status: 'conflict', version: 1 });
    expect(conflict!.record).toBeUndefined();

    // After a new grant, a cursor issued meanwhile expires, and the full resync returns the reading.
    await setConsent(true);
    for (const cursor of [pulled.cursor, snapshot.cursor!]) {
      const res = await get('/v1/sync/pull', { cursor });
      expect(res.status).toBe(410);
      expect(res.body).toMatchObject({ code: 'sync_cursor_expired' });
    }
    expect(readings(SyncSnapshotResponse.parse((await get('/v1/sync/snapshot')).body).records)).toEqual([id]);
  });

  it('refuses an invalid range', async () => {
    const user = await newUser();
    const res = await http(app)
      .get('/v1/vo2max')
      .query({ from: '2026-11-30', to: '2026-11-01' })
      .set('authorization', bearer(user));
    expect(res.status).toBe(400);
  });

  it('keeps each user’s readings and trend to themselves', async () => {
    const a = await newUser();
    const b = await newUser();
    const data = reading({ value: 55 });
    const id = randomUUID();
    expect((await push(a, 'vo2max_reading', data, id)).status).toBe('applied');
    // B can't take over A's row, but may hold the same sample id: the uniqueness is per user.
    expect(await push(b, 'vo2max_reading', reading({ value: 30 }), id)).toMatchObject({
      status: 'rejected',
      reason: 'id_conflict',
    });
    expect((await push(b, 'vo2max_reading', { ...data, value: 40 })).status).toBe('applied');
    expect(await trend(a)).toEqual([{ date: '2026-11-20', value: 55, source: 'apple_health' }]);
    expect(await trend(b)).toEqual([{ date: '2026-11-20', value: 40, source: 'apple_health' }]);
  });
});
