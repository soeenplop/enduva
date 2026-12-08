// Body metrics REST API (task 3.3b) against the LOCAL Supabase stack: manual values with version checks, the list by
// local day and kind, the smoothed trend, the health-data consent for every read and write, and each user's values
// kept to themselves.
import { BodyMetric, type BodyMetricData, BodyMetricList, BodyMetricTrend, consentVersions } from '@enduva/contracts';
import { smoothBodyTrend } from '@enduva/domain';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: body metrics e2e tests need `db:start` + `db:reset`');

const manual = (overrides: Partial<BodyMetricData> = {}): BodyMetricData => ({
  kind: 'weight',
  value: 80,
  measuredAt: '2026-12-07T06:30:00.000Z',
  timeZone: 'Europe/Berlin',
  source: 'manual',
  externalId: null,
  ...overrides,
});

describe.skipIf(auth === undefined)('body metrics API (e2e, local Supabase)', () => {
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
      .send({ source: 'web', ...body });
    expect(res.status).toBe(200);
  }
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }
  const get = (user: Session, path: string, query: Record<string, string> = {}) =>
    http(app).get(path).query(query).set('authorization', bearer(user));
  async function create(user: Session, data: BodyMetricData): Promise<BodyMetric> {
    const res = await http(app).post('/v1/body-metrics').set('authorization', bearer(user)).send(data);
    expect(res.status).toBe(201);
    return BodyMetric.parse(res.body);
  }
  const list = async (user: Session, query: Record<string, string>) => {
    const res = await get(user, '/v1/body-metrics', query);
    expect(res.status).toBe(200);
    return BodyMetricList.parse(res.body).items;
  };

  it('creates, reads, replaces and deletes a manual value with its version', async () => {
    const user = await newUser();
    const metric = await create(user, manual());
    expect(metric).toMatchObject({ version: 1, kind: 'weight', value: 80, source: 'manual' });

    const read = await get(user, `/v1/body-metrics/${metric.id}`);
    expect(read.status).toBe(200);
    expect(read.headers.etag).toBe('"1"');

    const put = (ifMatch: string) =>
      http(app)
        .put(`/v1/body-metrics/${metric.id}`)
        .set('authorization', bearer(user))
        .set('if-match', ifMatch)
        .send(manual({ value: 79.5 }));
    expect((await put('"1"')).body).toMatchObject({ version: 2, value: 79.5 });
    expect((await put('"1"')).status).toBe(412);

    const del = await http(app)
      .delete(`/v1/body-metrics/${metric.id}`)
      .set('authorization', bearer(user))
      .set('if-match', '"2"');
    expect(del.status).toBe(204);
    expect((await get(user, `/v1/body-metrics/${metric.id}`)).status).toBe(404);
  });

  it('refuses a HealthKit value and a value out of its kind’s range', async () => {
    const user = await newUser();
    for (const data of [manual({ source: 'healthkit', externalId: 'HK-1' }), manual({ kind: 'body_fat', value: 90 })]) {
      const res = await http(app).post('/v1/body-metrics').set('authorization', bearer(user)).send(data);
      expect(res.status).toBe(400);
    }
  });

  it('keeps a value’s source: a PUT can’t turn it into a HealthKit sample', async () => {
    const user = await newUser();
    const metric = await create(user, manual());
    const res = await http(app)
      .put(`/v1/body-metrics/${metric.id}`)
      .set('authorization', bearer(user))
      .set('if-match', '"1"')
      .send(manual({ source: 'healthkit', externalId: 'a0a0a0a0-0000-4000-8000-000000000000' }));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'bad_request' });
  });

  it('lists the values of a range of local days, newest first, optionally of one kind', async () => {
    const user = await newUser();
    // 23:30 UTC on 6 December is already 7 December in Berlin.
    const late = await create(user, manual({ measuredAt: '2026-12-06T23:30:00.000Z' }));
    const waist = await create(user, manual({ kind: 'waist', value: 82, measuredAt: '2026-12-07T07:00:00.000Z' }));
    await create(user, manual({ measuredAt: '2026-12-06T12:00:00.000Z' }));

    const day = { from: '2026-12-07', to: '2026-12-07' };
    expect((await list(user, day)).map((m) => m.id)).toEqual([waist.id, late.id]);
    expect((await list(user, { ...day, kind: 'weight' })).map((m) => m.id)).toEqual([late.id]);
    expect((await get(user, '/v1/body-metrics', { from: '2026-12-08', to: '2026-12-07' })).status).toBe(400);
  });

  it('returns the daily means with their smoothed trend, counting values before the range', async () => {
    const user = await newUser();
    const weights: [string, number][] = [
      ['2026-11-20', 82],
      ['2026-12-01', 81],
      ['2026-12-01', 80],
      ['2026-12-02', 80.6],
      ['2026-12-04', 79.8],
    ];
    for (const [date, value] of weights) await create(user, manual({ value, measuredAt: `${date}T06:30:00.000Z` }));
    await create(user, manual({ kind: 'waist', value: 82, measuredAt: '2026-12-02T06:30:00.000Z' }));

    const res = await get(user, '/v1/body-metrics/trend', { kind: 'weight', from: '2026-12-01', to: '2026-12-31' });
    expect(res.status).toBe(200);
    const { kind, days } = BodyMetricTrend.parse(res.body);
    expect(kind).toBe('weight');
    const expected = smoothBodyTrend([
      { date: '2026-11-20', value: 82 },
      { date: '2026-12-01', value: 80.5 },
      { date: '2026-12-02', value: 80.6 },
      { date: '2026-12-04', value: 79.8 },
    ]).slice(1);
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-04']);
    days.forEach((d, i) => {
      expect(d.value).toBe(expected[i]!.value);
      expect(d.trend).toBeCloseTo(expected[i]!.trend, 2);
    });
    // The warm-up value of 20 November pulls the trend above the range's own values.
    expect(days[0]!.trend).toBeGreaterThan(80.5);
  });

  it('returns a trend whose range starts on the first day of year 1', async () => {
    const user = await newUser();
    const res = await get(user, '/v1/body-metrics/trend', { kind: 'weight', from: '0001-01-01', to: '0001-12-31' });
    expect(res.status).toBe(200);
    expect(BodyMetricTrend.parse(res.body).days).toEqual([]);
  });

  it('needs the health-data consent for every read and write, not for a delete', async () => {
    const user = await newUser();
    const metric = await create(user, manual());
    await setConsent(user, false);

    const range = { from: '2026-12-01', to: '2026-12-31' };
    const refused = [
      await get(user, '/v1/body-metrics', range),
      await get(user, '/v1/body-metrics/trend', { kind: 'weight', ...range }),
      await get(user, `/v1/body-metrics/${metric.id}`),
      await http(app).post('/v1/body-metrics').set('authorization', bearer(user)).send(manual()),
      await http(app)
        .put(`/v1/body-metrics/${metric.id}`)
        .set('authorization', bearer(user))
        .set('if-match', '"1"')
        .send(manual()),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'consent_required' });
    }
    const del = await http(app)
      .delete(`/v1/body-metrics/${metric.id}`)
      .set('authorization', bearer(user))
      .set('if-match', '"1"');
    expect(del.status).toBe(204);
  });

  it('keeps each user’s values to themselves', async () => {
    const [owner, other] = [await newUser(), await newUser()];
    const metric = await create(owner, manual());
    expect((await get(other, `/v1/body-metrics/${metric.id}`)).status).toBe(404);
    expect(await list(other, { from: '2026-12-01', to: '2026-12-31' })).toEqual([]);
    const del = await http(app)
      .delete(`/v1/body-metrics/${metric.id}`)
      .set('authorization', bearer(other))
      .set('if-match', '"1"');
    expect(del.status).toBe(404);
  });
});
