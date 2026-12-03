// The AI egress gate (task 1.8) against the LOCAL Supabase stack. Acceptance: an AI job queued before the withdrawal
// of either consent (AI or health data) is not sent. Each case prepares the job's call while the consents are active,
// changes the account, then runs the job's step (`runPrompt`) and checks whether the recorded-fixture model was called.
import { consentVersions, type ConsentPurpose } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AiCall, type AiDeps, runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { testSummaryPrompt } from './ai-test-prompt.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: AI egress e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('AI egress gate (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    if (users.length > 0)
      await admin?.execute(sql`delete from app.account_deletions where user_id in (${sql.join(users, sql`, `)})`);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const setConsent = async (user: Session, purpose: ConsentPurpose, granted: boolean) => {
    const body = granted
      ? { granted, consentVersion: consentVersions[purpose], source: 'web' }
      : { granted, source: 'web' };
    const response = await http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(user)).send(body);
    expect(response.status).toBe(200);
  };
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) await setConsent(session, purpose, true);
    return session;
  }
  /** A queued job's call: prepared now, run later. */
  const queued = (user: Session): AiCall<{ distanceKm: number }> => ({
    userId: user.userId,
    input: { distanceKm: 10 },
    locale: 'en',
  });
  const fixture = () => {
    const model = replay(loadRecording('test-summary', testSummaryPrompt));
    const deps: AiDeps = { db: worker, models: fixtureModels(model) };
    return { model, deps };
  };

  it('sends a call while the account is active and both consents are given', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const { model, deps } = fixture();
    expect(await runPrompt(deps, testSummaryPrompt, queued(user))).toMatchObject({ status: 'done' });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it.each(['health_data', 'ai_coach'] as const)(
    'drops a job queued before the %s consent was withdrawn',
    async (withdrawn) => {
      const user = await newUser('health_data', 'ai_coach');
      const job = queued(user);
      await setConsent(user, withdrawn, false);
      const { model, deps } = fixture();
      expect(await runPrompt(deps, testSummaryPrompt, job)).toEqual({ status: 'refused' });
      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );

  it('fails closed without the feature’s own AI consent: never given, or only another AI purpose', async () => {
    const { model, deps } = fixture();
    for (const purposes of [[], ['health_data'], ['ai_coach'], ['health_data', 'ai_nutrition']] as const) {
      const user = await newUser(...purposes);
      expect(await runPrompt(deps, testSummaryPrompt, queued(user))).toEqual({ status: 'refused' });
    }
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('drops a job queued before the account deletion was requested', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const job = queued(user);
    const deletion = await http(app)
      .delete('/v1/me')
      .set('authorization', bearer(user))
      .send({ confirmation: 'DELETE' });
    expect(deletion.status).toBe(202);
    const { model, deps } = fixture();
    expect(await runPrompt(deps, testSummaryPrompt, job)).toEqual({ status: 'refused' });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  /** Resolves once some transaction waits for a lock of the given kind (advisory or not). */
  async function blockedOn(advisory: boolean) {
    for (let tries = 0; tries < 100; tries++) {
      const { rows } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_catalog.pg_locks where not granted and (locktype = 'advisory') = ${advisory}`,
      );
      if ((rows[0]?.n ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No transaction waits for ${advisory ? 'an advisory' : 'a row'} lock`);
  }

  it('drops a job when the account deletion commits while the gate waits for it', async () => {
    const user = await newUser('health_data', 'ai_coach');
    // A device that another transaction holds, so the deletion stops at revoking it: after its marker, before commit.
    await admin.execute(
      sql`insert into app.devices (user_id, kind, auth_session_id) values (${user.userId}, 'web', gen_random_uuid())`,
    );
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const holder = admin.transaction(async (tx) => {
      await tx.execute(sql`select from app.devices where user_id = ${user.userId} for update`);
      holding();
      await released;
    });
    await held;
    const deletion = http(app)
      .delete('/v1/me')
      .set('authorization', bearer(user))
      .send({ confirmation: 'DELETE' })
      .then((response) => response.status);
    await blockedOn(false);
    const { model, deps } = fixture();
    const job = runPrompt(deps, testSummaryPrompt, queued(user));
    // The gate waits for the account lock the deletion holds.
    await blockedOn(true);
    release();
    await holder;
    expect(await deletion).toBe(202);
    expect(await job).toEqual({ status: 'refused' });
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it('holds the consents through the call: a withdrawal during it waits until the call has ended', async () => {
    const user = await newUser('health_data', 'ai_coach');
    let withdrawal: Promise<unknown> | undefined;
    let withdrawn = false;
    const model = replay(loadRecording('test-summary', testSummaryPrompt), async () => {
      withdrawal = setConsent(user, 'ai_coach', false).then(() => (withdrawn = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The withdrawal is blocked on the consent row the call holds.
      expect(withdrawn).toBe(false);
    });
    const deps: AiDeps = { db: worker, models: fixtureModels(model) };
    expect(await runPrompt(deps, testSummaryPrompt, queued(user))).toMatchObject({ status: 'done' });
    await withdrawal;
    expect(withdrawn).toBe(true);
    // Once it has committed, nothing more is sent.
    expect(await runPrompt(deps, testSummaryPrompt, queued(user))).toEqual({ status: 'refused' });
    expect(model.doGenerateCalls).toHaveLength(1);
  });
});
