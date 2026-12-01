// Activities as a synced entity (task 1.1, ADR-0003/0004) against the LOCAL Supabase stack: push and pull through the
// production registry, the health-data consent hook, the payload contract, dedupe and cross-tenant isolation.
import { randomUUID } from 'node:crypto';

import {
  ACTIVITY_MAX_LAPS,
  type ActivityData,
  consentVersions,
  Problem,
  type SyncMutation,
  SyncPullResponse,
  SyncPushResponse,
  SyncSnapshotResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity sync e2e tests need `db:start` + `db:reset`');

describe.skipIf(auth === undefined)('activity sync (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        // Consent changes are recorded in the privacy event log first (ADR-0007).
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (consent) await setConsent(session, true);
    return session;
  }
  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'ios' }
      : { granted, source: 'ios' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  }
  async function push(user: Session, ...mutations: SyncMutation[]) {
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results;
  }
  async function pull(user: Session) {
    const res = await http(app).get('/v1/sync/pull').set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return SyncPullResponse.parse(res.body).changes.filter((change) => change.entity === 'activity');
  }

  const mutation = { entity: 'activity' } as const;
  const create = (id: string, payload: unknown = activityData()): SyncMutation =>
    ({ ...mutation, mutationId: randomUUID(), entityId: id, op: 'upsert', payload }) as SyncMutation;
  const update = (id: string, baseVersion: number, payload: unknown): SyncMutation =>
    ({ ...mutation, mutationId: randomUUID(), entityId: id, op: 'upsert', baseVersion, payload }) as SyncMutation;
  const remove = (id: string, baseVersion: number): SyncMutation => ({
    ...mutation,
    mutationId: randomUUID(),
    entityId: id,
    op: 'delete',
    baseVersion,
  });
  const restore = (id: string, baseVersion: number, payload: ActivityData): SyncMutation => ({
    ...mutation,
    mutationId: randomUUID(),
    entityId: id,
    op: 'restore',
    baseVersion,
    payload,
  });

  it('creates an activity and pulls it back with all fields and laps', async () => {
    const user = await newUser();
    const id = randomUUID();
    const data = activityData();
    const [result] = await push(user, create(id, data));
    expect(result).toMatchObject({ status: 'applied', version: 1, duplicate: false });

    const [record] = await pull(user);
    expect(record).toMatchObject({ entity: 'activity', id, version: 1, deleted: false });
    const { startedAt, ...rest } = record!.data as ActivityData;
    const { startedAt: sentAt, ...sent } = data;
    expect(rest).toEqual(sent);
    expect(new Date(startedAt).toISOString()).toBe(sentAt);

    const res = await http(app).get('/v1/sync/snapshot').set('authorization', bearer(user));
    expect(SyncSnapshotResponse.parse(res.body).records.map((r) => r.id)).toContain(id);
  });

  it('applies updates against the base version and refuses an invalid payload', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, create(id));
    const [updated] = await push(user, update(id, 1, activityData({ title: 'Edited', laps: [] })));
    expect(updated).toMatchObject({ status: 'applied', version: 2 });
    expect(updated!.record!.data).toMatchObject({ title: 'Edited', laps: [] });

    const invalid = [
      { ...activityData(), unknown: true },
      activityData({ avgHeartRate: 400 }),
      activityData({ sport: 'swim' as never }),
      activityData({ startedAt: 'yesterday' }),
      { ...activityData(), laps: [{ index: 0, kind: 'auto_km' }] },
    ];
    const results = await push(user, ...invalid.map((payload) => update(id, 2, payload)));
    expect(results.map((r) => [r.status, r.reason])).toEqual(invalid.map(() => ['rejected', 'invalid_payload']));
  });

  it('needs the health-data consent to create, edit or restore, but not to delete', async () => {
    const user = await newUser(false);
    const id = randomUUID();
    expect(await push(user, create(id))).toMatchObject([{ status: 'rejected', reason: 'consent_required' }]);
    expect(await pull(user)).toEqual([]);

    await setConsent(user, true);
    expect(await push(user, create(id))).toMatchObject([{ status: 'applied', version: 1 }]);

    await setConsent(user, false);
    expect(await push(user, update(id, 1, activityData({ title: 'After withdrawal' })))).toMatchObject([
      { status: 'rejected', reason: 'consent_required' },
    ]);
    expect(await push(user, remove(id, 1))).toMatchObject([{ status: 'applied', version: 2 }]);
    expect(await push(user, restore(id, 2, activityData()))).toMatchObject([
      { status: 'rejected', reason: 'consent_required' },
    ]);
    expect(await pull(user)).toMatchObject([{ id, deleted: true, data: null }]);
  });

  it('keeps one activity per source and external id, tombstones included', async () => {
    const user = await newUser();
    const data = activityData();
    const first = randomUUID();
    await push(user, create(first, data));
    expect(await push(user, create(randomUUID(), data))).toMatchObject([
      { status: 'rejected', reason: 'constraint_violation' },
    ]);
    await push(user, remove(first, 1));
    expect(await push(user, create(randomUUID(), data))).toMatchObject([
      { status: 'rejected', reason: 'constraint_violation' },
    ]);
    // Another account may import the same source record.
    expect(await push(await newUser(), create(randomUUID(), data))).toMatchObject([{ status: 'applied' }]);
  });

  it("never reaches another user's activity", async () => {
    const owner = await newUser();
    const other = await newUser();
    const id = randomUUID();
    await push(owner, create(id));

    expect(await push(other, create(id))).toMatchObject([{ status: 'rejected', reason: 'id_conflict' }]);
    expect(await push(other, update(id, 1, activityData({ title: 'Hijacked' })))).toMatchObject([{ status: 'gone' }]);
    expect(await push(other, remove(id, 1))).toMatchObject([{ status: 'gone' }]);
    expect(await pull(other)).toEqual([]);
    expect(await pull(owner)).toMatchObject([{ id, version: 1, data: { title: 'Morning run' } }]);
  });

  it('accepts left-out nullable fields as null, as the Swift client encodes them', async () => {
    const user = await newUser();
    const id = randomUUID();
    const { title: _t, movingTimeS: _m, rpe: _r, device: _d, laps, ...rest } = activityData();
    const sparse = { ...rest, laps: laps.map(({ avgHeartRate: _hr, ...lap }) => lap) };
    expect(await push(user, create(id, sparse))).toMatchObject([{ status: 'applied' }]);
    const [record] = await pull(user);
    expect(record!.data).toMatchObject({ title: null, movingTimeS: null, rpe: null, device: null });
    expect((record!.data as ActivityData).laps.map((lap) => lap.avgHeartRate)).toEqual([null, null]);
  });

  it('takes an activity with the most laps in one push, and refuses a body over the push limit', async () => {
    const user = await newUser();
    const laps = Array.from({ length: ACTIVITY_MAX_LAPS }, (_, index) => ({
      index,
      kind: 'pool_length' as const,
      startOffsetS: 1_234_567.891_234 + index,
      durationS: 12_345.678_912,
      distanceM: 25.000_000_001,
      avgHeartRate: 145.123_456_789,
      avgSpeedMps: 0.812_345_678_9,
    }));
    const id = randomUUID();
    expect(await push(user, create(id, activityData({ sport: 'swim_pool', laps })))).toMatchObject([
      { status: 'applied' },
    ]);
    const [record] = await pull(user);
    expect((record!.data as ActivityData).laps).toHaveLength(ACTIVITY_MAX_LAPS);

    const tooLarge = Array.from({ length: 8 }, () => create(randomUUID(), activityData({ laps })));
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations: tooLarge });
    expect(res.status).toBe(413);
    expect(Problem.parse(res.body).code).toBe('payload_too_large');
  });
});
