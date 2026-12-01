// Sign in with Apple tokens end to end (task 0.14) against the LOCAL Supabase stack and a stub of Apple's endpoints
// (test/apple-stub.ts): storing a token per client ID, refusing foreign or invalid ones, and the account purge
// revoking each token with its own client ID before the account goes.
import { createDatabase, type Database } from '@enduva/db';
import { randomUUID } from 'node:crypto';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { authUserDeleter } from '../src/account-deletion/auth-admin.js';
import { type PurgeDeps, runPendingDeletions } from '../src/account-deletion/purge.js';
import { appleConfig } from '../src/apple/apple-config.js';
import { appleTokenRevoker } from '../src/apple/revoke.js';
import { decryptToken } from '../src/apple/token-crypto.js';
import { loadWorkerEnv } from '../src/config/env.js';
import { type AppleStub, ENCRYPTION_KEY, KEY_ID, P8_BASE64, startAppleStub, TEAM_ID } from './apple-stub.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: Apple e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('Sign in with Apple tokens (e2e, local Supabase, Apple stub)', () => {
  let apple: AppleStub;
  let app: NestExpressApplication;
  let unconfigured: NestExpressApplication;
  let admin: Database;
  let deps: PurgeDeps;
  const users: string[] = [];
  const appleEnv = () => ({
    APPLE_SIGNIN_TEAM_ID: TEAM_ID,
    APPLE_SIGNIN_KEY_ID: KEY_ID,
    APPLE_SIGNIN_P8: P8_BASE64,
    APPLE_TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
    APPLE_AUTH_URL: apple.url,
  });

  beforeAll(async () => {
    if (auth === undefined) return;
    apple = await startAppleStub();
    const base = {
      DATABASE_URL: LOCAL_POOLER_URL,
      AUTH_ISSUER: auth.issuer,
      PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
    };
    app = await createTestApp(testEnv({ ...base, ...appleEnv() }));
    unconfigured = await createTestApp(testEnv(base));
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    const projectUrl = auth.issuer.replace(/\/auth\/v1$/, '');
    const workerEnv = loadWorkerEnv({ DATABASE_URL: WORKER_URL, ...appleEnv() });
    deps = {
      db: createDatabase({ connectionString: WORKER_URL, max: 2 }),
      deleteAuthUser: authUserDeleter(projectUrl, auth.secretKey),
      deleteObjects: () => Promise.resolve(),
      revokeAppleToken: appleTokenRevoker(appleConfig(workerEnv)),
    };
  });

  afterAll(async () => {
    await Promise.all([app?.close(), unconfigured?.close(), apple?.close()]);
    if (users.length > 0) {
      const ids = sql.join(
        users.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      await admin.execute(sql`delete from app.account_deletions where user_id in (${ids})`);
      await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    }
    await Promise.all([admin?.$client.end(), deps?.db.$client.end()]);
  });

  beforeEach(() => {
    if (apple === undefined) return;
    apple.calls.length = 0;
    apple.revokeStatus = 200;
    apple.hold = Promise.resolve();
  });

  /**
   * A user with a profile and, if `withApple`, an Apple identity with a fresh subject, which the Apple stub then
   * answers with.
   */
  async function user(withApple: boolean): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    if (withApple) {
      const sub = `apple-${randomUUID()}`;
      apple.next = { sub };
      await admin.execute(
        sql`insert into auth.identities (id, user_id, provider_id, provider, identity_data, created_at, updated_at)
            values (gen_random_uuid(), ${session.userId}, ${sub}, 'apple', ${JSON.stringify({ sub })}::jsonb, now(), now())`,
      );
    }
    expect((await status(session)).status).toBe(200);
    return session;
  }

  const status = (session: Session, target = app) =>
    http(target).get('/v1/me/apple').set('authorization', `Bearer ${session.accessToken}`);
  const store = (session: Session, body: object, target = app) =>
    http(target).post('/v1/me/apple/tokens').set('authorization', `Bearer ${session.accessToken}`).send(body);
  const storedTokens = async (userId: string) =>
    (
      await admin.execute<{ client_id: string; ciphertext: string }>(
        sql`select client_id, refresh_token_ciphertext as ciphertext from app.apple_tokens where user_id = ${userId}
            order by client_id`,
      )
    ).rows;

  it('stores the refresh token of an iOS code and a web sign-in, encrypted, per client ID', async () => {
    const session = await user(true);
    expect((await status(session)).body).toEqual({ linked: true, revocable: false });

    expect((await store(session, { client: 'ios', authorizationCode: 'code-1' })).status).toBe(204);
    expect(apple.calls).toMatchObject([
      { path: '/auth/token', clientId: 'de.enduva.app', fields: { grant_type: 'authorization_code', code: 'code-1' } },
    ]);
    expect(apple.calls[0]!.fields['redirect_uri']).toBeUndefined();

    expect((await store(session, { client: 'web', refreshToken: 'web-refresh' })).status).toBe(204);
    expect(apple.calls[1]).toMatchObject({
      clientId: 'de.enduva.web',
      fields: { grant_type: 'refresh_token', refresh_token: 'web-refresh' },
    });
    // The web re-auth redeems its code with the web return URL.
    expect((await store(session, { client: 'web', authorizationCode: 'code-2' })).status).toBe(204);
    expect(apple.calls[2]!.fields['redirect_uri']).toBe('https://app.enduva.de/auth/apple');

    const rows = await storedTokens(session.userId);
    expect(rows.map((row) => row.client_id)).toEqual(['de.enduva.app', 'de.enduva.web']);
    const key = Buffer.from(ENCRYPTION_KEY, 'base64');
    expect(rows.map((row) => decryptToken(key, session.userId, row.client_id, row.ciphertext))).toEqual([
      'refresh-for-code-1',
      'refresh-for-code-2',
    ]);
    expect(rows.every((row) => !row.ciphertext.includes('refresh'))).toBe(true);
    expect((await status(session)).body).toEqual({ linked: true, revocable: true });
  });

  it("refuses tokens of another Apple ID, Apple's invalid grants, accounts without Apple and bad bodies", async () => {
    const session = await user(true);
    apple.next = { sub: 'someone-else' };
    expect((await store(session, { client: 'ios', authorizationCode: 'c' })).body).toMatchObject({
      status: 409,
      code: 'apple_account_mismatch',
    });
    apple.next = { error: 'invalid_grant', status: 400 };
    expect((await store(session, { client: 'ios', authorizationCode: 'c' })).body).toMatchObject({
      status: 400,
      code: 'apple_grant_invalid',
    });
    apple.next = { error: 'server_error', status: 500 };
    expect((await store(session, { client: 'ios', authorizationCode: 'c' })).body).toMatchObject({
      status: 503,
      code: 'apple_unavailable',
    });
    expect((await store(session, { client: 'ios', refreshToken: 'r' })).body).toMatchObject({ code: 'bad_request' });
    expect(await storedTokens(session.userId)).toEqual([]);

    const emailOnly = await user(false);
    expect((await status(emailOnly)).body).toEqual({ linked: false, revocable: false });
    expect((await store(emailOnly, { client: 'ios', authorizationCode: 'c' })).body).toMatchObject({
      code: 'apple_not_linked',
    });
    expect((await store(session, { client: 'ios', authorizationCode: 'c' }, unconfigured)).body).toMatchObject({
      status: 503,
      code: 'apple_unavailable',
    });
  });

  it('stores nothing from a capture still waiting on Apple when the account is deleted and purged', async () => {
    const session = await user(true);
    let release!: () => void;
    apple.hold = new Promise((resolve) => (release = resolve));
    const capture = store(session, { client: 'ios', authorizationCode: 'slow-code' }).then((res) => res);
    // Apple has the request; no database connection is held meanwhile.
    while (!apple.calls.some((call) => call.fields['code'] === 'slow-code'))
      await new Promise((r) => setTimeout(r, 10));
    const deletion = await http(app)
      .delete('/v1/me')
      .set('authorization', `Bearer ${session.accessToken}`)
      .send({ confirmation: 'DELETE' });
    expect(deletion.status).toBe(202);
    expect((await runPendingDeletions(deps, (_userId, error) => expect.fail(String(error)))).failed).toEqual([]);
    release();
    expect((await capture).body).toMatchObject({ status: 401, code: 'device_revoked' });
    expect(await storedTokens(session.userId)).toEqual([]);
  });

  it('revokes every token with its own client ID when the account is purged, and retries if Apple fails', async () => {
    const session = await user(true);
    await store(session, { client: 'ios', authorizationCode: 'ios-code' });
    await store(session, { client: 'web', authorizationCode: 'web-code' });
    expect(
      (
        await http(app)
          .delete('/v1/me')
          .set('authorization', `Bearer ${session.accessToken}`)
          .send({ confirmation: 'DELETE' })
      ).status,
    ).toBe(202);
    apple.calls.length = 0;

    apple.revokeStatus = 503;
    const failed = await runPendingDeletions(deps, () => undefined);
    expect(failed.failed).toContain(session.userId);
    expect(await storedTokens(session.userId)).toHaveLength(2);

    apple.revokeStatus = 200;
    apple.calls.length = 0;
    const done = await runPendingDeletions(deps, (_userId, error) => expect.fail(String(error)));
    expect(done.failed).toEqual([]);
    expect(
      apple.calls
        .filter((call) => call.path === '/auth/revoke')
        .map((call) => [call.clientId, call.fields['token'], call.fields['token_type_hint']]),
    ).toEqual([
      ['de.enduva.app', 'refresh-for-ios-code', 'refresh_token'],
      ['de.enduva.web', 'refresh-for-web-code', 'refresh_token'],
    ]);
    expect(await storedTokens(session.userId)).toEqual([]);
  });
});
