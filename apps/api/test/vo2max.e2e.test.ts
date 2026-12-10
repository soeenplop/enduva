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

  it('holds the consent lock while a stale delete waits on the row lock, blocking withdrawal until commit', async () => {
    const user = await newUser();
    const id = randomUUID();
    expect((await push(user, 'vo2max_reading', reading(), id)).status).toBe('applied');

    const staleDelete = () =>
      http(app)
        .post('/v1/sync/push')
        .set('authorization', bearer(user))
        .send({
          mutations: [
            { mutationId: randomUUID(), entity: 'vo2max_reading', entityId: id, op: 'delete', baseVersion: 9 },
          ],
        });
    const withdraw = () =>
      http(app)
        .put('/v1/me/consents/health_data')
        .set('authorization', bearer(user))
        .send({ granted: false, source: 'ios' });

    let pushReq: Promise<Awaited<ReturnType<typeof staleDelete>>> | undefined;
    let withdrawReq: Promise<Awaited<ReturnType<typeof withdraw>>> | undefined;
    let withdrawSettled = false;
    try {
      await admin.transaction(async (tx) => {
        await tx.execute(sql`select 1 from app.vo2max_readings where id = ${id} for update`);
        const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        const holderPid = rows[0]!.pid;

        pushReq = Promise.resolve(staleDelete());
        void pushReq.catch(() => undefined);

        let pushPid: number | undefined;
        await expect
          .poll(async () => {
            const { rows: waiting } = await admin.execute<{ pid: number }>(
              sql`select pid from pg_stat_activity
                  where query like '%vo2max_readings%for update%'
                    and ${holderPid} = any(pg_blocking_pids(pid))`,
            );
            pushPid = waiting[0]?.pid;
            return pushPid !== undefined;
          })
          .toBe(true);

        withdrawReq = Promise.resolve(withdraw()).then((res) => {
          withdrawSettled = true;
          return res;
        });
        void withdrawReq.catch(() => undefined);

        await expect
          .poll(async () => {
            const { rows: waiting } = await admin.execute<{ waiting: boolean }>(
              sql`select exists (select from pg_stat_activity
                  where query like 'update app.consents%'
                    and ${pushPid!} = any(pg_blocking_pids(pid))) as waiting`,
            );
            return waiting[0]?.waiting;
          })
          .toBe(true);
        expect(withdrawSettled).toBe(false);
      });
    } finally {
      await Promise.allSettled([pushReq, withdrawReq]);
    }

    const pushRes = (await pushReq)!;
    const withdrawRes = (await withdrawReq)!;
    expect(pushRes.status).toBe(200);
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body).toMatchObject({ purpose: 'health_data', granted: false });
    const [conflict] = SyncPushResponse.parse(pushRes.body).results;
    expect(conflict).toMatchObject({ status: 'conflict', version: 1, record: { id, deleted: false } });

    // Once withdrawn, a valid delete still works and its tombstone flows through pull (snapshots drop tombstones).
    const delRes = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({
        mutations: [{ mutationId: randomUUID(), entity: 'vo2max_reading', entityId: id, op: 'delete', baseVersion: 1 }],
      });
    expect(delRes.status).toBe(200);
    expect(SyncPushResponse.parse(delRes.body).results[0]).toMatchObject({
      status: 'applied',
      version: 2,
      record: { entity: 'vo2max_reading', id, deleted: true, data: null },
    });
    const pulled = SyncPullResponse.parse(
      (await http(app).get('/v1/sync/pull').set('authorization', bearer(user))).body,
    );
    expect(pulled.changes.filter((r) => r.entity === 'vo2max_reading')).toMatchObject([
      { id, version: 2, deleted: true, data: null },
    ]);
    const snap = SyncSnapshotResponse.parse(
      (await http(app).get('/v1/sync/snapshot').set('authorization', bearer(user))).body,
    );
    expect(snap.records.filter((r) => r.entity === 'vo2max_reading')).toEqual([]);
  });

  it('waits for an in-flight withdrawal on push and pull, returning no live reading once it commits', async () => {
    const user = await newUser();
    const id = randomUUID();
    expect((await push(user, 'vo2max_reading', reading(), id)).status).toBe('applied');

    const staleDelete = () =>
      http(app)
        .post('/v1/sync/push')
        .set('authorization', bearer(user))
        .send({
          mutations: [
            { mutationId: randomUUID(), entity: 'vo2max_reading', entityId: id, op: 'delete', baseVersion: 9 },
          ],
        });
    const pullReqFn = () => http(app).get('/v1/sync/pull').set('authorization', bearer(user));

    let pushReq: Promise<Awaited<ReturnType<typeof staleDelete>>> | undefined;
    let pullReq: Promise<Awaited<ReturnType<typeof pullReqFn>>> | undefined;
    try {
      await admin.transaction(async (tx) => {
        await tx.execute(
          sql`update app.consents set revoked_at = now(), revoked_source = 'ios'
              where user_id = ${user.userId} and purpose = 'health_data' and revoked_at is null`,
        );
        const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        const withdrawPid = rows[0]!.pid;

        pushReq = Promise.resolve(staleDelete());
        void pushReq.catch(() => undefined);
        pullReq = Promise.resolve(pullReqFn());
        void pullReq.catch(() => undefined);

        // Both push and pull wait on the consent row lock; push already holds the sync_state lock first (ADR-0006).
        await expect
          .poll(async () => {
            const { rows: waiting } = await admin.execute<{ waiting: number; holds_feed: boolean }>(
              sql`with blocked as (
                    select pid from pg_stat_activity
                    where query like '%from app.consents%for share%'
                      and ${withdrawPid} = any(pg_blocking_pids(pid))
                  )
                  select (select count(*)::int from blocked) as waiting,
                         exists (select from pg_locks
                                 where pid in (select pid from blocked)
                                   and relation = 'app.sync_state'::regclass
                                   and mode = 'RowExclusiveLock') as holds_feed`,
            );
            return waiting[0];
          })
          .toEqual({ waiting: 2, holds_feed: true });
      });
    } finally {
      await Promise.allSettled([pushReq, pullReq]);
    }

    const pushRes = (await pushReq)!;
    const pullRes = (await pullReq)!;
    expect(pushRes.status).toBe(200);
    expect(pullRes.status).toBe(200);
    const [conflict] = SyncPushResponse.parse(pushRes.body).results;
    expect(conflict).toMatchObject({ status: 'conflict', version: 1 });
    expect(conflict!.record).toBeUndefined();
    expect(SyncPullResponse.parse(pullRes.body).changes.filter((r) => r.entity === 'vo2max_reading')).toEqual([]);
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
