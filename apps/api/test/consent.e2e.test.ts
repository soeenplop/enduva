// Consent records and enforcement end to end (task 0.13a) against the LOCAL Supabase stack: grant and withdraw per
// purpose, the health-data guard on ingestion (body data in `PATCH /v1/me`), a job queued before a withdrawal doing
// nothing, and consent rows staying with their user.
import { ConsentList, consentVersions, Problem } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withHealthDataConsent } from '../src/consent/consent.js';
import { type LoggedEvent, type PrivacyLog, postgresPrivacyLog } from '../src/privacy-log/log.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';
import { createTestApp, http, testEnv, UNREACHABLE_DATABASE_URL } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: consent e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('consent (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let standIn: StandIn;
  let log: PrivacyLog;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    standIn = await privacyLogStandIn();
    log = postgresPrivacyLog(standIn.url);
    app = await createTestApp(
      testEnv({ DATABASE_URL: LOCAL_POOLER_URL, AUTH_ISSUER: auth.issuer, PRIVACY_LOG_DATABASE_URL: standIn.url }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end(), log?.close()]);
    await standIn?.drop();
  });

  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    return session;
  }

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const list = (user: Session) => http(app).get('/v1/me/consents').set('authorization', bearer(user));
  const put = (user: Session, purpose: string, body: object) =>
    http(app).put(`/v1/me/consents/${purpose}`).set('authorization', bearer(user)).send(body);
  const grant = (user: Session, purpose: keyof typeof consentVersions = 'health_data', source = 'web') =>
    put(user, purpose, { granted: true, consentVersion: consentVersions[purpose], source });
  const withdraw = (user: Session, purpose = 'health_data', source = 'ios') =>
    put(user, purpose, { granted: false, source });
  /** A direct ingestion request: body data, the only health data the API takes so far. */
  async function setHeight(user: Session, heightCm: number | null) {
    const me = await http(app).get('/v1/me').set('authorization', bearer(user));
    return http(app)
      .patch('/v1/me')
      .set('authorization', bearer(user))
      .set('if-match', me.headers.etag as string)
      .send({ heightCm });
  }
  const rows = async (userId: string) =>
    (
      await admin.execute<{ purpose: string; granted_source: string; revoked_source: string | null; revoked: boolean }>(
        sql`select purpose, granted_source, revoked_source, revoked_at is not null as revoked
            from app.consents where user_id = ${userId} order by granted_at`,
      )
    ).rows;

  it('lists every purpose, not granted, for a new user', async () => {
    const res = await list(await newUser());
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(ConsentList.strict().parse(res.body).consents).toEqual(
      (['health_data', 'ai_nutrition', 'ai_coach'] as const).map((purpose) => ({
        purpose,
        granted: false,
        consentVersion: null,
        grantedAt: null,
        currentVersion: consentVersions[purpose],
      })),
    );
  });

  it('rejects body data without consent, accepts it with consent and rejects it again after withdrawal', async () => {
    const user = await newUser();
    const refused = await setHeight(user, 180);
    expect(refused.status).toBe(403);
    expect(Problem.parse(refused.body).code).toBe('consent_required');

    const granted = await grant(user);
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({
      purpose: 'health_data',
      granted: true,
      consentVersion: consentVersions.health_data,
    });
    expect((await setHeight(user, 180)).body).toMatchObject({ heightCm: 180 });

    expect((await withdraw(user)).body).toMatchObject({ granted: false, consentVersion: null, grantedAt: null });
    expect((await setHeight(user, 181)).status).toBe(403);
    // Clearing body data stays possible.
    expect((await setHeight(user, null)).body).toMatchObject({ heightCm: null });
  });

  it('keeps each purpose separate, records version, time and source, and keeps the history', async () => {
    const user = await newUser();
    expect((await grant(user, 'ai_coach', 'ios')).status).toBe(200);
    expect((await grant(user, 'ai_coach', 'ios')).status).toBe(200); // idempotent
    expect((await setHeight(user, 175)).status).toBe(403); // AI consent is not health-data consent
    expect((await withdraw(user, 'ai_coach', 'web')).status).toBe(200);
    expect((await withdraw(user, 'ai_coach', 'web')).status).toBe(200); // idempotent
    expect((await grant(user, 'ai_coach', 'web')).status).toBe(200);
    expect(await rows(user.userId)).toEqual([
      { purpose: 'ai_coach', granted_source: 'ios', revoked_source: 'web', revoked: true },
      { purpose: 'ai_coach', granted_source: 'web', revoked_source: null, revoked: false },
    ]);
    const { consents } = ConsentList.parse((await list(user)).body);
    expect(consents.filter((consent) => consent.granted).map((consent) => consent.purpose)).toEqual(['ai_coach']);
  });

  it('refuses an outdated text version, an unknown purpose and an invalid body without writing', async () => {
    const user = await newUser();
    const outdated = await put(user, 'health_data', { granted: true, consentVersion: '2020-01', source: 'web' });
    expect(outdated.status).toBe(409);
    expect(Problem.parse(outdated.body).code).toBe('consent_version_outdated');
    expect((await put(user, 'marketing', { granted: false, source: 'web' })).status).toBe(400);
    expect((await put(user, 'health_data', { granted: true, source: 'web' })).status).toBe(400);
    expect(await rows(user.userId)).toEqual([]);
  });

  it('skips the work of a job queued before the withdrawal', async () => {
    const user = await newUser();
    await grant(user);
    const processed: string[] = [];
    // A health-data job as it runs in the worker: its payload names the user.
    const runJob = (data: { userId: string; file: string }) =>
      withHealthDataConsent(worker, data.userId, async () => void processed.push(data.file));
    const queued = [
      { userId: user.userId, file: 'before.fit' },
      { userId: user.userId, file: 'after.fit' },
    ];
    await runJob(queued[0]!);
    await withdraw(user);
    await runJob(queued[1]!);
    expect(processed).toEqual(['before.fit']);
  });

  it("never shows or changes another user's consent", async () => {
    const [first, second] = [await newUser(), await newUser()];
    await grant(first);
    await grant(first, 'ai_nutrition');
    await withdraw(second);
    expect(ConsentList.parse((await list(second)).body).consents.every((consent) => !consent.granted)).toBe(true);
    expect((await setHeight(second, 170)).status).toBe(403);
    const ran = await withHealthDataConsent(worker, second.userId, () => Promise.resolve(true));
    expect(ran).toBeUndefined();
    expect((await rows(first.userId)).map((row) => [row.purpose, row.revoked])).toEqual([
      ['health_data', false],
      ['ai_nutrition', false],
    ]);
  });

  async function eventsOf(userId: string): Promise<LoggedEvent[]> {
    const events: LoggedEvent[] = [];
    for await (const event of log.events()) if (event.userId === userId) events.push(event);
    return events;
  }

  it('records every grant and withdrawal in the privacy event log, in order', async () => {
    const user = await newUser();
    expect((await grant(user, 'ai_nutrition', 'ios')).status).toBe(200);
    expect((await withdraw(user, 'ai_nutrition', 'web')).status).toBe(200);
    expect(
      (await eventsOf(user.userId)).map((event) =>
        event.type === 'consent_change'
          ? {
              purpose: event.purpose,
              granted: event.granted,
              consentVersion: event.consentVersion,
              source: event.source,
            }
          : event.type,
      ),
    ).toEqual([
      { purpose: 'ai_nutrition', granted: true, consentVersion: consentVersions.ai_nutrition, source: 'ios' },
      { purpose: 'ai_nutrition', granted: false, consentVersion: null, source: 'web' },
    ]);
  });

  it('takes effect in log order when two changes of one purpose overlap', async () => {
    const user = await newUser();
    // The first request creates the profile; the race below must not wait on that insert instead.
    expect((await list(user)).status).toBe(200);
    // The withdrawal is in the log but hasn't committed when the grant arrives.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const appended: string[] = [];
    const slow: PrivacyLog = {
      ...log,
      async append(event, id) {
        await log.append(event, id);
        const label = event.type === 'consent_change' && event.granted ? 'grant' : 'withdrawal';
        appended.push(label);
        if (label === 'withdrawal') await held;
      },
      events: (options) => log.events(options),
      // The suite closes the real log.
      close: () => Promise.resolve(),
    };
    const racing = await createTestApp(
      testEnv({ DATABASE_URL: LOCAL_POOLER_URL, AUTH_ISSUER: auth!.issuer, PRIVACY_LOG_DATABASE_URL: standIn.url }),
      { privacyLog: slow },
    );
    try {
      const send = (body: object) =>
        http(racing)
          .put('/v1/me/consents/ai_coach')
          .set('authorization', bearer(user))
          .send(body)
          .then((res) => res);
      const withdrawal = send({ granted: false, source: 'web' });
      while (appended.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
      const grant = send({ granted: true, consentVersion: consentVersions.ai_coach, source: 'web' });
      // The grant waits for the withdrawal's commit before it writes its own event.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(appended).toEqual(['withdrawal']);
      release();
      expect((await withdrawal).status).toBe(200);
      expect((await grant).status).toBe(200);
      expect(appended).toEqual(['withdrawal', 'grant']);
      // The last event in the log is the state that took effect.
      const events = (await eventsOf(user.userId)).filter((event) => event.type === 'consent_change');
      expect(events.at(-1)).toMatchObject({ granted: true });
      expect(ConsentList.parse((await list(user)).body).consents).toContainEqual(
        expect.objectContaining({ purpose: 'ai_coach', granted: true }),
      );
    } finally {
      release();
      await racing.close();
    }
  });

  it('changes no consent while the privacy event log is unreachable', async () => {
    const down = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth!.issuer,
        PRIVACY_LOG_DATABASE_URL: UNREACHABLE_DATABASE_URL,
      }),
    );
    try {
      const user = await newUser();
      const res = await http(down)
        .put('/v1/me/consents/health_data')
        .set('authorization', bearer(user))
        .send({ granted: true, consentVersion: consentVersions.health_data, source: 'web' });
      expect(res.status).toBe(503);
      expect(Problem.parse(res.body).code).toBe('privacy_log_unavailable');
      expect(await rows(user.userId)).toEqual([]);
    } finally {
      await down.close();
    }
  });

  it('needs a token like every other route', async () => {
    expect((await http(app).get('/v1/me/consents')).status).toBe(401);
    expect((await http(app).put('/v1/me/consents/health_data').send({ granted: false, source: 'web' })).status).toBe(
      401,
    );
  });
});
