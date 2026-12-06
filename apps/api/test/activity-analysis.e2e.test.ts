// The AI activity analysis (task 1.9) against the LOCAL Supabase stack: queued on ingest or on request only with both
// consents, written by the worker's step (`analyse`) from a recorded fixture in the user's language, dropped when a
// consent is withdrawn before the call, quota-limited (under the user's quota lock), scoped to its owner, and
// `unavailable` without a provider.
import { randomUUID } from 'node:crypto';

import { ActivityAnalysis, type ConsentPurpose, consentVersions, SyncPushResponse } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityAnalysisPrompt } from '../src/ai/prompts/activity-analysis.js';
import { analyse } from '../src/ai/training/analysis.js';
import { syncEntities } from '../src/sync/entity.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { activityData } from './activity-fixtures.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activity analysis e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const QUOTA = 3;

/** A run that started an hour ago (analysed on ingest), or on a day long past (only on request). */
const recent = () => activityData({ startedAt: new Date(Date.now() - 3_600_000).toISOString() });
const old = () => activityData({ startedAt: '2026-01-10T07:30:00.000Z' });

describe.skipIf(auth === undefined)('AI activity analysis (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];
  const recording = () => loadRecording('activity-analysis-e2e', activityAnalysisPrompt);

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      AI_DAILY_QUOTA: String(QUOTA),
    });
    // The API never calls the model; it only needs to know AI is configured.
    const models = fixtureModels(replay(recording()));
    app = await createTestApp(env, { models, syncEntities: syncEntities({ quota: QUOTA }) });
    unconfigured = await createTestApp(env);
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close()]);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const setConsent = async (user: Session, purpose: ConsentPurpose, granted: boolean) => {
    const body = granted
      ? { granted, consentVersion: consentVersions[purpose], source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  };
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) await setConsent(session, purpose, true);
    return session;
  }
  async function push(user: Session, data = recent(), on = app): Promise<string> {
    const mutations = [
      { mutationId: randomUUID(), entity: 'activity', entityId: randomUUID(), op: 'upsert', payload: data },
    ];
    const res = await http(on).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results[0]!.record!.id;
  }
  const get = (user: Session, id: string, on = app) =>
    http(on).get(`/v1/activities/${id}/analysis`).set('authorization', bearer(user));
  const regenerate = (user: Session, id: string, on = app) =>
    http(on).post(`/v1/activities/${id}/analysis/regenerate`).set('authorization', bearer(user));
  const analysisOf = async (user: Session, id: string) => {
    const res = await get(user, id);
    expect(res.status).toBe(200);
    return ActivityAnalysis.parse(res.body);
  };
  const work = (user: Session, id: string, model = replay(recording())) =>
    analyse({ db: worker, models: fixtureModels(model) }, user.userId, id).then((outcome) => ({ outcome, model }));

  it('analyses a new activity after ingest, in the user’s language, and records the usage', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    expect(await analysisOf(user, id)).toMatchObject({ status: 'pending' });

    const { outcome, model } = await work(user, id);
    expect(outcome).toBe('ready');
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(await analysisOf(user, id)).toMatchObject({
      status: 'ready',
      text: (JSON.parse(recording().responses[0]!.text) as { analysis: string }).analysis,
      locale: 'de',
      prompt: 'activity-analysis@1',
      model: 'fixture-model',
    });
    const usage = await admin.execute(sql`select feature, prompt from app.ai_usage where user_id = ${user.userId}`);
    expect(usage.rows).toEqual([{ feature: 'activity_analysis', prompt: 'activity-analysis@1' }]);

    // Regenerating queues it again, once, however often it is asked.
    expect((await regenerate(user, id)).body).toMatchObject({ status: 'pending' });
    expect((await regenerate(user, id)).status).toBe(202);
    expect((await analysisOf(user, id)).text).toBeUndefined();
  });

  it('queues an older activity only on request', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    expect(await analysisOf(user, id)).toEqual({ status: 'none' });
    const res = await regenerate(user, id);
    expect(res.status).toBe(202);
    expect(ActivityAnalysis.parse(res.body)).toMatchObject({ status: 'pending' });
  });

  it('queues and sends nothing without the AI consent, and says why', async () => {
    const user = await newUser('health_data');
    const id = await push(user);
    expect(await analysisOf(user, id)).toEqual({ status: 'unavailable', reason: 'ai_consent_required' });
    const res = await regenerate(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ai_consent_required' });
    expect((await get(user, id)).body).toEqual({ status: 'unavailable', reason: 'ai_consent_required' });
  });

  it.each(['ai_coach', 'health_data'] as const)(
    'drops a queued analysis when %s is withdrawn before the call',
    async (purpose) => {
      const user = await newUser('health_data', 'ai_coach');
      const id = await push(user);
      await setConsent(user, purpose, false);
      const { outcome, model } = await work(user, id);
      expect(outcome).toBe('dropped');
      expect(model.doGenerateCalls).toHaveLength(0);
      const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
      expect(rows.rows).toHaveLength(0);
    },
  );

  it('needs the health-data consent to read it', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    await setConsent(user, 'health_data', false);
    const res = await get(user, id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'consent_required' });
  });

  it('is limited by the daily quota', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    await admin.execute(
      sql`insert into app.ai_usage (user_id, feature, prompt, model_id, input_tokens, output_tokens)
          select ${user.userId}, 'activity_analysis', 'activity-analysis@1', 'fixture-model', 1, 1
          from generate_series(1, ${QUOTA})`,
    );
    const res = await regenerate(user, id);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ code: 'ai_quota_exceeded' });
    // An ingest past the quota queues nothing either.
    expect(await analysisOf(user, await push(user))).toEqual({ status: 'none' });
  });

  it('is not queued while a routine generation of the user holds the quota lock', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, old());
    // A generation holds the lock through its model call; queueing must neither wait on it nor overtake it.
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai_quota:${user.userId}`}, 0))`);
      const res = await regenerate(user, id);
      expect(res.status).toBe(429);
      expect(res.body).toMatchObject({ code: 'rate_limited' });
      expect(await analysisOf(user, await push(user))).toEqual({ status: 'none' });
    });
    expect(await analysisOf(user, id)).toEqual({ status: 'none' });
    expect((await regenerate(user, id)).status).toBe(202);
  });

  it('is the owner’s only', async () => {
    const owner = await newUser('health_data', 'ai_coach');
    const other = await newUser('health_data', 'ai_coach');
    const id = await push(owner);
    expect((await get(other, id)).status).toBe(404);
    expect((await regenerate(other, id)).status).toBe(404);
    expect((await analysisOf(owner, id)).status).toBe('pending');
  });

  it('goes with its activity', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user);
    expect((await http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user))).status).toBe(204);
    expect((await get(user, id)).status).toBe(404);
    const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });

  it('is unavailable without a provider: nothing is queued, regenerate is refused', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const id = await push(user, recent(), unconfigured);
    expect((await get(user, id, unconfigured)).body).toEqual({ status: 'unavailable', reason: 'not_configured' });
    const res = await regenerate(user, id, unconfigured);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'ai_unavailable' });
    const rows = await admin.execute(sql`select from app.activity_analyses where activity_id = ${id}`);
    expect(rows.rows).toHaveLength(0);
  });
});
