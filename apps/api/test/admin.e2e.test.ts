// The admin area (task 5.3, ADR-0012) against the LOCAL Supabase stack. Acceptance: admin-only. Every admin endpoint
// answers 401 without a session and 403 to a user who isn't an admin, and changes nothing for them. An admin's quota
// override and entitlement apply, the AI kill switch refuses every provider call (request paths answer
// `ai_unavailable`, a worker job is dropped like one without consent) until it is off again, and each change is in the
// audit log. Runs serially (test:e2e): the kill switch is global.
import { type AdminUserList, type ConsentPurpose, consentVersions } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { MockLanguageModelV4 } from 'ai/test';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AiDeps, runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { testSummaryPrompt } from './ai-test-prompt.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
  WORKER_URL,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: admin e2e tests need `db:start` + `db:reset`');

const QUOTA = 5;
const CHOICES = { goal: 'strength', daysPerWeek: 1, experience: 'beginner', equipment: ['barbell'] };
const ANSWER = {
  name: 'Strength Basics',
  sessions: [
    { name: 'Full Body', exercises: [{ exercise: 'barbell-squat', sets: 3, reps: 5, repsMax: null, restS: 180 }] },
  ],
};

/** Every admin endpoint, with a valid request for it. */
const endpoints = (target: string) =>
  [
    { method: 'get', path: '/v1/admin/users' },
    { method: 'put', path: `/v1/admin/users/${target}/ai-quota`, body: { dailyQuota: 0 } },
    { method: 'put', path: `/v1/admin/users/${target}/entitlement`, body: { tier: 'premium', validUntil: null } },
    { method: 'get', path: '/v1/admin/feature-flags' },
    { method: 'put', path: '/v1/admin/feature-flags/ai_kill_switch', body: { enabled: true } },
    { method: 'get', path: '/v1/admin/audit-log' },
  ] as const;

describe.skipIf(auth === undefined)('admin area (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let db: Database;
  let worker: Database;
  let admin: Session;
  let user: Session;
  const users: string[] = [];
  let generated = 0;

  beforeAll(async () => {
    if (auth === undefined) return;
    const model = new MockLanguageModelV4({
      modelId: 'fixture-model',
      doGenerate: async () => {
        generated += 1;
        return {
          content: [{ type: 'text', text: JSON.stringify(ANSWER) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 20, text: 20, reasoning: 0 },
          },
          response: { modelId: 'fixture-model' },
          warnings: [],
        };
      },
    });
    app = await createTestApp(
      testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth.issuer, AI_DAILY_QUOTA: String(QUOTA) }),
      { models: fixtureModels(model) },
    );
    db = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 1 });
    admin = await newUser();
    user = await newUser('health_data', 'ai_coach');
    await db.execute(sql`update app.profiles set role = 'admin' where user_id = ${admin.userId}`);
  });

  afterAll(async () => {
    await db?.execute(sql`delete from app.feature_flags where key = 'ai_kill_switch'`);
    if (users.length > 0) {
      const ids = sql.join(
        users.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      await db?.execute(sql`delete from app.admin_audit_log where actor_id in (${ids}) or target_user_id in (${ids})`);
    }
    await app?.close();
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
    await Promise.all([db?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (session: Session) => `Bearer ${session.accessToken}`;
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    // The first request creates the profile.
    expect((await http(app).get('/v1/me').set('authorization', bearer(session))).status).toBe(200);
    for (const purpose of purposes) {
      const response = await http(app)
        .put(`/v1/me/consents/${purpose}`)
        .set('authorization', bearer(session))
        .send({ granted: true, consentVersion: consentVersions[purpose], source: 'web' });
      expect(response.status).toBe(200);
    }
    return session;
  }
  const call = (endpoint: ReturnType<typeof endpoints>[number], session?: Session) => {
    let request = http(app)[endpoint.method](endpoint.path);
    if (session !== undefined) request = request.set('authorization', bearer(session));
    return 'body' in endpoint ? request.send(endpoint.body) : request;
  };
  const asAdmin = (method: 'get' | 'put', path: string, body?: object) => {
    const request = http(app)[method](path).set('authorization', bearer(admin));
    return body === undefined ? request : request.send(body);
  };
  const generate = (session: Session) =>
    http(app).post('/v1/ai/routine-generations').set('authorization', bearer(session)).send(CHOICES);
  const auditCount = async () =>
    Number((await db.execute<{ n: string }>(sql`select count(*) as n from app.admin_audit_log`)).rows[0]!.n);

  it('answers 401 without a session on every admin endpoint', async () => {
    for (const endpoint of endpoints(user.userId)) {
      const response = await call(endpoint);
      expect({ path: endpoint.path, status: response.status }).toEqual({ path: endpoint.path, status: 401 });
    }
  });

  it('answers 403 to a user who is not an admin on every admin endpoint, and changes nothing', async () => {
    const before = await auditCount();
    for (const endpoint of endpoints(user.userId)) {
      const response = await call(endpoint, user);
      expect({ path: endpoint.path, status: response.status, code: response.body.code }).toEqual({
        path: endpoint.path,
        status: 403,
        code: 'forbidden',
      });
    }
    // Searching by email never reaches Auth for a non-admin either.
    expect((await http(app).get('/v1/admin/users?q=a@example.com').set('authorization', bearer(user))).status).toBe(
      403,
    );
    expect(await auditCount()).toBe(before);
    const { rows } = await db.execute(
      sql`select from app.ai_quota_overrides where user_id = ${user.userId}
          union all select from app.feature_flags where enabled`,
    );
    expect(rows).toEqual([]);
  });

  it('lists users without health data, found by ID prefix or exact email', async () => {
    const byId = await asAdmin('get', `/v1/admin/users?q=${user.userId.slice(0, 13)}`);
    expect(byId.status).toBe(200);
    expect(byId.headers['cache-control']).toBe('no-store');
    expect(byId.body).toMatchObject({ total: 1, defaultAiQuota: QUOTA });
    expect(byId.body.users[0]).toMatchObject({
      id: user.userId,
      role: 'user',
      consents: ['ai_coach', 'health_data'],
      aiQuota: QUOTA,
      aiQuotaOverride: null,
      tier: 'free',
      manualEntitlement: null,
    });
    expect(Object.keys((byId.body as AdminUserList).users[0]!).sort()).toEqual(
      [
        'aiCalls24h',
        'aiCalls30d',
        'aiQuota',
        'aiQuotaOverride',
        'aiTokens30d',
        'consents',
        'createdAt',
        'deletionRequested',
        'id',
        'lastActiveAt',
        'locale',
        'manualEntitlement',
        'role',
        'suspended',
        'tier',
      ].sort(),
    );

    const authUser = await fetch(`${auth!.issuer}/admin/users/${user.userId}`, {
      headers: { apikey: auth!.secretKey, authorization: `Bearer ${auth!.secretKey}` },
    });
    const { email } = (await authUser.json()) as { email: string };
    const byEmail = await asAdmin('get', `/v1/admin/users?q=${encodeURIComponent(email.toUpperCase())}`);
    expect(byEmail.body.users.map((u: { id: string }) => u.id)).toEqual([user.userId]);
    expect(JSON.stringify(byEmail.body)).not.toContain(email);
    const nobody = await asAdmin('get', '/v1/admin/users?q=nobody-here%40example.com');
    expect(nobody.body).toMatchObject({ users: [], total: 0 });
    expect((await asAdmin('get', '/v1/admin/users?limit=0')).status).toBe(400);
  });

  it('applies a quota override to the user’s next AI request, and goes back to the default', async () => {
    const set = await asAdmin('put', `/v1/admin/users/${user.userId}/ai-quota`, { dailyQuota: 0 });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ id: user.userId, aiQuota: 0, aiQuotaOverride: 0 });
    expect((await generate(user)).body).toMatchObject({ code: 'ai_quota_exceeded' });

    const cleared = await asAdmin('put', `/v1/admin/users/${user.userId}/ai-quota`, { dailyQuota: null });
    expect(cleared.body).toMatchObject({ aiQuota: QUOTA, aiQuotaOverride: null });
    expect((await generate(user)).status).toBe(200);

    expect((await asAdmin('put', `/v1/admin/users/${user.userId}/ai-quota`, { dailyQuota: -1 })).status).toBe(400);
    const missing = await asAdmin('put', '/v1/admin/users/00000000-0000-4000-8000-0000000000ff/ai-quota', {
      dailyQuota: 3,
    });
    expect(missing.status).toBe(404);
  });

  it('sets a manual entitlement, only with an end in the future', async () => {
    const validUntil = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const set = await asAdmin('put', `/v1/admin/users/${user.userId}/entitlement`, { tier: 'premium', validUntil });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ tier: 'premium', manualEntitlement: { tier: 'premium', validUntil } });
    const free = await asAdmin('put', `/v1/admin/users/${user.userId}/entitlement`, { tier: 'free', validUntil: null });
    expect(free.body).toMatchObject({ tier: 'free', manualEntitlement: { tier: 'free', validUntil: null } });
    const past = await asAdmin('put', `/v1/admin/users/${user.userId}/entitlement`, {
      tier: 'premium',
      validUntil: '2020-01-01T00:00:00Z',
    });
    expect(past.status).toBe(400);
  });

  it('stops every AI call while the kill switch is on, and resumes once it is off', async () => {
    const replayed = replay(loadRecording('test-summary', testSummaryPrompt));
    const deps: AiDeps = { db: worker, models: fixtureModels(replayed) };
    const job = { userId: user.userId, input: { distanceKm: 10 }, locale: 'en' as const };
    const before = generated;
    try {
      const on = await asAdmin('put', '/v1/admin/feature-flags/ai_kill_switch', { enabled: true });
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ key: 'ai_kill_switch', enabled: true });
      expect((await asAdmin('get', '/v1/admin/feature-flags')).body.flags).toEqual([
        { key: 'ai_kill_switch', enabled: true, updatedAt: on.body.updatedAt },
      ]);

      const refused = await generate(user);
      expect(refused.status).toBe(503);
      expect(refused.body).toMatchObject({ code: 'ai_unavailable' });
      expect(generated).toBe(before);
      // A worker job is dropped as if consent were missing: nothing is sent.
      expect(await runPrompt(deps, testSummaryPrompt, job)).toEqual({ status: 'refused' });
      expect(replayed.doGenerateCalls).toHaveLength(0);
    } finally {
      const off = await asAdmin('put', '/v1/admin/feature-flags/ai_kill_switch', { enabled: false });
      expect(off.body).toMatchObject({ enabled: false });
    }
    expect((await generate(user)).status).toBe(200);
    expect(await runPrompt(deps, testSummaryPrompt, job)).toMatchObject({ status: 'done' });
    expect((await asAdmin('put', '/v1/admin/feature-flags/unknown', { enabled: true })).status).toBe(404);
  });

  it('records who changed what in the audit log, newest first', async () => {
    const log = await asAdmin('get', '/v1/admin/audit-log?limit=200');
    expect(log.status).toBe(200);
    const mine = (log.body.entries as { actorId: string; action: string; targetUserId: string | null }[])
      .filter((entry) => entry.actorId === admin.userId)
      .map(({ action, targetUserId }) => ({ action, targetUserId }));
    expect(mine).toEqual([
      { action: 'feature_flag_set', targetUserId: null },
      { action: 'feature_flag_set', targetUserId: null },
      { action: 'entitlement_set', targetUserId: user.userId },
      { action: 'entitlement_set', targetUserId: user.userId },
      { action: 'ai_quota_cleared', targetUserId: user.userId },
      { action: 'ai_quota_set', targetUserId: user.userId },
    ]);
  });
});
