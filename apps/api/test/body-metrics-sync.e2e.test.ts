// Body metrics sync (task 3.3b) against the LOCAL Supabase stack: manual values and HealthKit samples through push and
// pull (ADR-0004), each sample stored once, the per-kind ranges, and the health-data consent for writes and reads.
import { randomUUID } from 'node:crypto';

import {
  type BodyMetricData,
  consentVersions,
  SyncPullResponse,
  type SyncMutationResult,
  SyncPushResponse,
  SyncSnapshotResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: body metrics sync e2e tests need `db:start` + `db:reset`');

const weight = (overrides: Partial<BodyMetricData> = {}): BodyMetricData => ({
  kind: 'weight',
  value: 72.4,
  measuredAt: '2026-12-07T06:30:00.000Z',
  timeZone: 'Europe/Berlin',
  source: 'healthkit',
  externalId: randomUUID().toUpperCase(),
  ...overrides,
});

interface Mutation {
  readonly entityId?: string;
  readonly mutationId?: string;
  readonly op?: 'upsert' | 'delete' | 'restore';
  readonly baseVersion?: number;
  readonly payload?: unknown;
}

describe.skipIf(auth === undefined)('body metrics sync (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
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
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted ? { granted, consentVersion: consentVersions.health_data } : { granted };
    const res = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ source: 'ios', ...body });
    expect(res.status).toBe(200);
  }
  async function newUser(consent = true): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    if (consent) await setConsent(session, true);
    return session;
  }
  async function push(user: Session, ...mutations: Mutation[]): Promise<SyncMutationResult[]> {
    const body = {
      mutations: mutations.map((m) => ({
        mutationId: randomUUID(),
        entityId: randomUUID(),
        op: 'upsert',
        entity: 'body_metric',
        ...m,
      })),
    };
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results;
  }
  const get = (user: Session, path: string) => http(app).get(path).set('authorization', bearer(user));
  const metrics = <R extends { entity: string }>(records: readonly R[]) =>
    records.filter((r) => r.entity === 'body_metric');
  const statuses = (results: readonly SyncMutationResult[]) => results.map((r) => [r.status, r.reason]);

  it('syncs a HealthKit weight, a manual body fat and a waist measurement', async () => {
    const user = await newUser();
    const values = [
      weight(),
      weight({ kind: 'body_fat', value: 18.5, source: 'manual', externalId: null }),
      {
        kind: 'waist',
        value: 82,
        measuredAt: '2026-12-07T06:35:00+01:00',
        timeZone: 'Europe/Berlin',
        source: 'manual',
      },
    ];
    const results = await push(user, ...values.map((payload) => ({ payload })));
    expect(results.every((r) => r.status === 'applied')).toBe(true);

    const pulled = SyncPullResponse.parse((await get(user, '/v1/sync/pull')).body);
    // The instant comes back in UTC, compared as an ISO string; a left-out externalId is null.
    const data = metrics(pulled.changes).map((c) => {
      const record = c.data as BodyMetricData;
      return { ...record, measuredAt: new Date(record.measuredAt).toISOString() };
    });
    expect(data).toHaveLength(3);
    expect(data).toEqual(
      expect.arrayContaining([
        values[0],
        values[1],
        { ...values[2], measuredAt: '2026-12-07T05:35:00.000Z', externalId: null },
      ]),
    );
  });

  it('stores a HealthKit sample once, also after it was deleted', async () => {
    const user = await newUser();
    const sample = weight();
    const [id, mutationId] = [randomUUID(), randomUUID()];
    expect(statuses(await push(user, { entityId: id, mutationId, payload: sample }))).toEqual([['applied', null]]);
    expect((await push(user, { entityId: id, mutationId, payload: sample }))[0]).toMatchObject({ duplicate: true });
    const results = await push(
      user,
      { entityId: id, payload: sample },
      { payload: sample },
      { entityId: id, op: 'delete', baseVersion: 1 },
      { payload: sample },
    );
    expect(statuses(results)).toEqual([
      ['conflict', null],
      ['rejected', 'constraint_violation'],
      ['applied', null],
      ['rejected', 'constraint_violation'],
    ]);
  });

  it('refuses values out of their kind’s range and a sample id that does not match the source', async () => {
    const user = await newUser();
    const results = await push(
      user,
      { payload: weight({ value: 5 }) },
      { payload: weight({ kind: 'body_fat', value: 90 }) },
      { payload: weight({ externalId: null }) },
      { payload: weight({ source: 'manual' }) },
    );
    expect(results.map((r) => r.reason)).toEqual(Array(4).fill('invalid_payload'));
  });

  it('needs the health-data consent to write, not to delete', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, { entityId: id, payload: weight() });
    await setConsent(user, false);
    const results = await push(user, { payload: weight() }, { entityId: id, op: 'delete', baseVersion: 1 });
    expect(statuses(results)).toEqual([
      ['rejected', 'consent_required'],
      ['applied', null],
    ]);
  });

  it('returns no live value through pull or snapshot while the consent is withdrawn', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, { entityId: id, payload: weight() });
    await setConsent(user, false);

    expect(metrics(SyncPullResponse.parse((await get(user, '/v1/sync/pull')).body).changes)).toEqual([]);
    expect(metrics(SyncSnapshotResponse.parse((await get(user, '/v1/sync/snapshot')).body).records)).toEqual([]);

    await setConsent(user, true);
    const records = metrics(SyncSnapshotResponse.parse((await get(user, '/v1/sync/snapshot')).body).records);
    expect(records.map((r) => r.id)).toEqual([id]);
  });

  it('keeps each user’s values to themselves', async () => {
    const [owner, other] = [await newUser(), await newUser()];
    const id = randomUUID();
    await push(owner, { entityId: id, payload: weight() });
    expect(metrics(SyncPullResponse.parse((await get(other, '/v1/sync/pull')).body).changes)).toEqual([]);
    const results = await push(
      other,
      { entityId: id, baseVersion: 1, payload: weight({ value: 99 }) },
      { entityId: id, op: 'delete', baseVersion: 1 },
    );
    expect(statuses(results)).toEqual([
      ['gone', null],
      ['gone', null],
    ]);
  });
});
