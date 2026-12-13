// Watch device session (task 2.8a, ADR-0005) against the LOCAL Supabase stack: link codes are single-use, expire and
// are replaced; the exchange mints a separate, registered session that refreshes on its own; a Watch can't link; the
// Watch limit holds; phone sign-out (revoke-all), single revocation and account deletion all lock the Watch out with
// `device_revoked` and end its session at Auth, so its refresh token is refused; a code dies with the iPhone session
// that created it, also when it signs out while the Watch's session is minted; revoke-all ends the iPhone's own session
// too; a deletion committed while a registration waits leaves no Watch; and concurrent requests can't leave two codes,
// slip a code past a sign-out or exceed the limit.
import { createDatabase, type Database } from '@enduva/db';
import { DEVICE_MAX_WATCHES, DeviceLink, DeviceList, DeviceSession, Problem } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reconcileFromAuth } from '../src/account-deletion/auth-reconcile.js';
import { supabaseAuth } from '../src/account-deletion/auth-admin.js';
import { markDeletionAtAuth, mirroredSessions, mirrorEndedSessions } from '../src/auth/revocation-mirror.js';
import type { SupabaseAuth } from '../src/auth/supabase-auth.js';
import { DEVICE_EXCHANGE_LIMIT, SESSION_MINTER } from '../src/devices/devices.controller.js';
import { runSessionEnds } from '../src/devices/session-end.js';
import type { MintedSession, SessionMinter } from '../src/devices/session-minter.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: devices e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const SECRET_KEY = Buffer.alloc(32, 7);

describe.skipIf(auth === undefined)('Watch device session (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let supabase: SupabaseAuth;
  const created: string[] = [];
  let ip = 0;
  const INTERNAL_SECRET = 'internal-client-ip-secret-for-tests-0123456789';

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    supabase = supabaseAuth(auth.issuer.replace(/\/auth\/v1$/, ''), auth.secretKey);
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
        INTERNAL_CLIENT_IP_SECRET: INTERNAL_SECRET,
      }),
      { sessionSecretKey: SECRET_KEY },
    );
  });

  afterAll(async () => {
    await app?.close();
    await admin?.$client.end();
    await worker?.$client.end();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
  });

  async function user(): Promise<Session> {
    const session = await newUser(auth!);
    created.push(session.userId);
    return session;
  }

  const bearer = (token: string) => `Bearer ${token}`;

  // Link and exchange are throttled per client IP; each call comes from its own forwarded address (src/client-ip.ts).
  const fromNewIp = <T extends { set: (name: string, value: string) => T }>(req: T): T =>
    req.set('x-enduva-client-ip', `198.51.100.${++ip % 250}`).set('x-enduva-internal-secret', INTERNAL_SECRET);
  const linkRequest = () => fromNewIp(http(app).post('/v1/devices/link'));

  async function link(phone: Session): Promise<string> {
    const res = await linkRequest().set('authorization', bearer(phone.accessToken));
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    return DeviceLink.parse(res.body).code;
  }

  const exchange = (code: unknown, name?: string) =>
    fromNewIp(http(app).post('/v1/devices/exchange')).send(name === undefined ? { code } : { code, name });

  async function linkWatch(phone: Session): Promise<DeviceSession> {
    const res = await exchange(await link(phone), 'Apple Watch');
    expect(res.status).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    return DeviceSession.parse(res.body);
  }

  const me = (token: string) => http(app).get('/v1/me').set('authorization', bearer(token));

  const code = (res: { body: unknown }) => Problem.parse(res.body).code;

  const refreshAt = (refreshToken: string) =>
    fetch(`${auth!.issuer}/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: auth!.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });

  async function refresh(refreshToken: string): Promise<string> {
    const response = await refreshAt(refreshToken);
    expect(response.status).toBe(200);
    return ((await response.json()) as { access_token: string }).access_token;
  }

  /** Auth refuses the refresh token (its session is gone). */
  async function expectRefreshRefused(refreshToken: string): Promise<void> {
    const response = await refreshAt(refreshToken);
    await response.body?.cancel();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  }

  /** Auth itself refuses the access token, e.g. for reading or changing the user. */
  async function expectAuthRefuses(accessToken: string): Promise<void> {
    const response = await fetch(`${auth!.issuer}/user`, {
      headers: { apikey: auth!.publishableKey, authorization: bearer(accessToken) },
    });
    await response.body?.cancel();
    expect(response.status).toBe(403);
  }

  /** The iPhone's sign-out at Auth (this session only). */
  async function signOutAtAuth(session: Session): Promise<void> {
    const response = await fetch(`${auth!.issuer}/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: auth!.publishableKey, authorization: bearer(session.accessToken) },
    });
    expect(response.status).toBe(204);
  }

  /** Runs `during` right after the next mint, before the API registers the minted session; resolves to that session. */
  function afterNextMint(during: () => Promise<void>): Promise<MintedSession> {
    const minter = app.get<SessionMinter>(SESSION_MINTER);
    const mint = minter.mint.bind(minter);
    return new Promise((resolve) => {
      minter.mint = async (email) => {
        minter.mint = mint;
        const minted = await mint(email);
        await during();
        resolve(minted);
        return minted;
      };
    });
  }

  const activeWatches = async (userId: string) =>
    (
      await admin.execute<{ count: number }>(
        sql`select count(*)::int as count from app.devices
            where user_id = ${userId} and kind = 'watch' and revoked_at is null`,
      )
    ).rows[0]?.count;

  it('gives the Watch its own registered session, which refreshes on its own', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);

    const claims = decodeJwt(watch.accessToken);
    expect(claims.sub).toBe(phone.userId);
    expect(claims['session_id']).not.toBe(phone.sessionId);
    expect(new Date(watch.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await me(watch.accessToken)).status).toBe(200);

    const list = await http(app).get('/v1/devices').set('authorization', bearer(watch.accessToken));
    expect(list.status).toBe(200);
    expect(DeviceList.parse(list.body).items).toEqual([
      expect.objectContaining({ id: watch.deviceId, kind: 'watch', name: 'Apple Watch', current: true }),
    ]);

    const refreshed = await refresh(watch.refreshToken);
    expect(decodeJwt(refreshed)['session_id']).toBe(claims['session_id']);
    expect((await me(refreshed)).status).toBe(200);
    // The phone's session is untouched.
    expect((await me(phone.accessToken)).status).toBe(200);
  });

  it('redeems a code once, and only the latest code of the account', async () => {
    const phone = await user();
    const first = await link(phone);
    const second = await link(phone);
    expect(code(await exchange(first))).toBe('link_code_invalid');
    expect((await exchange(second)).status).toBe(201);
    const reused = await exchange(second);
    expect(reused.status).toBe(400);
    expect(code(reused)).toBe('link_code_invalid');
  });

  it('refuses an expired, unknown or malformed code', async () => {
    const phone = await user();
    const expired = await link(phone);
    await admin.execute(
      sql`update app.device_links set created_at = now() - interval '3 minutes', expires_at = now() - interval '1 minute'
          where user_id = ${phone.userId}`,
    );
    expect(code(await exchange(expired))).toBe('link_code_invalid');
    expect(code(await exchange('A'.repeat(43)))).toBe('link_code_invalid');
    for (const body of ['short', 'A'.repeat(42) + '=', 42, null])
      expect(code(await exchange(body))).toBe('bad_request');
    expect(code(await exchange(await link(phone), 'bad\u0000name'))).toBe('bad_request');
  });

  it("doesn't let a Watch session create link codes", async () => {
    const watch = await linkWatch(await user());
    const res = await linkRequest().set('authorization', bearer(watch.accessToken));
    expect(res.status).toBe(403);
    expect(code(res)).toBe('forbidden');
  });

  it('holds the Watch limit', async () => {
    const phone = await user();
    expect((await me(phone.accessToken)).status).toBe(200);
    await admin.execute(
      sql`insert into app.devices (user_id, kind, auth_session_id)
          select ${phone.userId}, 'watch', gen_random_uuid() from generate_series(1, ${DEVICE_MAX_WATCHES})`,
    );
    const res = await linkRequest().set('authorization', bearer(phone.accessToken));
    expect(res.status).toBe(409);
    expect(code(res)).toBe('device_limit');
  });

  it('locks the Watch out after the phone signs out and ends its session at Auth', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    const other = await linkWatch(phone);
    const pending = await link(phone);

    const res = await http(app).post('/v1/devices/revoke-all').set('authorization', bearer(phone.accessToken));
    expect(res.status).toBe(204);

    for (const device of [watch, other]) {
      const refused = await me(device.accessToken);
      expect(refused.status).toBe(401);
      expect(code(refused)).toBe('device_revoked');
      await expectRefreshRefused(device.refreshToken);
      await expectAuthRefuses(device.accessToken);
    }
    // Pending codes are gone, and the phone's own session is ended at Auth as well.
    expect(code(await exchange(pending))).toBe('link_code_invalid');
    expect(code(await me(phone.accessToken))).toBe('unauthorized');
    await expectAuthRefuses(phone.accessToken);
  });

  // A sign-out only at Auth (no revoke-all) isn't seen here (ADR-0010 → Watch link consume and registration).
  it("doesn't register a Watch whose iPhone signed out while its session was minted", async () => {
    const phone = await user();
    const pending = await link(phone);
    const minted = afterNextMint(async () => {
      const res = await http(app).post('/v1/devices/revoke-all').set('authorization', bearer(phone.accessToken));
      expect(res.status).toBe(204);
    });
    const res = await exchange(pending);
    expect(res.status).toBe(400);
    expect(code(res)).toBe('link_code_invalid');
    expect(res.body).not.toHaveProperty('accessToken');
    expect(await activeWatches(phone.userId)).toBe(0);
    await expectRefreshRefused((await minted).refreshToken);
  });

  it("doesn't register a Watch once a deletion commits while the registration waits for it", async () => {
    const phone = await user();
    const pending = await link(phone);
    // The deletion's transaction (DELETE /v1/me), held open until the registration waits on the account-status lock.
    const deletion = await admin.$client.connect();
    const key = sql`hashtextextended('app.account:' || ${phone.userId}::text, 0)`;
    try {
      await deletion.query('begin');
      await deletion.query("select pg_advisory_xact_lock(hashtextextended('app.account:' || $1::text, 0))", [
        phone.userId,
      ]);
      await deletion.query('insert into app.account_deletions (user_id) values ($1)', [phone.userId]);
      await deletion.query('update app.devices set revoked_at = now() where user_id = $1 and revoked_at is null', [
        phone.userId,
      ]);
      const minted = afterNextMint(async () => undefined);
      const exchanged = exchange(pending).then((res) => res);
      await expect
        .poll(
          async () =>
            (
              await admin.execute<{ waiting: boolean }>(
                sql`select exists (select from pg_locks where locktype = 'advisory' and not granted
                                   and ((classid::bigint << 32) | objid::bigint) = ${key}) as waiting`,
              )
            ).rows[0]?.waiting,
          { timeout: 10_000 },
        )
        .toBe(true);
      await deletion.query('commit');
      const res = await exchanged;
      expect(res.status).toBe(400);
      expect(code(res)).toBe('link_code_invalid');
      expect(res.body).not.toHaveProperty('accessToken');
      expect(await activeWatches(phone.userId)).toBe(0);
      await expectRefreshRefused((await minted).refreshToken);
    } finally {
      await deletion.query('rollback').catch(() => undefined);
      deletion.release();
    }
  });

  it('ends a code with the iPhone session that created it, even without revoke-all', async () => {
    const phone = await user();
    const pending = await link(phone);
    await signOutAtAuth(phone);
    expect(code(await exchange(pending))).toBe('link_code_invalid');
  });

  it('leaves exactly one redeemable code after concurrent requests', async () => {
    const phone = await user();
    const codes = await Promise.all(Array.from({ length: 5 }, () => link(phone)));
    const statuses = await Promise.all(codes.map(async (pending) => (await exchange(pending)).status));
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 400)).toHaveLength(4);
  });

  it('lets no code created alongside a sign-out survive it, without the Auth logout', async () => {
    const phone = await user();
    const signOut = http(app).post('/v1/devices/revoke-all').set('authorization', bearer(phone.accessToken));
    const [created, revoked] = await Promise.all([
      Promise.all(
        Array.from({ length: 3 }, async () => {
          const res = await linkRequest().set('authorization', bearer(phone.accessToken));
          // After the revoke-all has committed, the ended session can't create one at all.
          return res.status === 201 ? DeviceLink.parse(res.body).code : code(res);
        }),
      ),
      signOut.then((res) => res.status),
    ]);
    expect(revoked).toBe(204);
    for (const outcome of created)
      if (outcome !== 'unauthorized') expect(code(await exchange(outcome))).toBe('link_code_invalid');
    expect(await activeWatches(phone.userId)).toBe(0);
  });

  it('holds the Watch limit under concurrent links', async () => {
    const phone = await user();
    expect((await me(phone.accessToken)).status).toBe(200);
    await admin.execute(
      sql`insert into app.devices (user_id, kind, auth_session_id)
          select ${phone.userId}, 'watch', gen_random_uuid() from generate_series(1, ${DEVICE_MAX_WATCHES - 1})`,
    );
    const attempts = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const res = await linkRequest().set('authorization', bearer(phone.accessToken));
        if (res.status !== 201) return code(res);
        const exchanged = await exchange(DeviceLink.parse(res.body).code);
        return exchanged.status === 201 ? 'linked' : code(exchanged);
      }),
    );
    // Each code replaces the earlier ones, and registration counts under the account's lock: exactly one links.
    expect(attempts.filter((outcome) => outcome === 'linked')).toHaveLength(1);
    expect(await activeWatches(phone.userId)).toBe(DEVICE_MAX_WATCHES);
    expect(code(await linkRequest().set('authorization', bearer(phone.accessToken)))).toBe('device_limit');
  });

  it('revokes a single device of its own account only', async () => {
    const phone = await user();
    const other = await user();
    const watch = await linkWatch(phone);

    const foreign = await http(app)
      .delete(`/v1/devices/${watch.deviceId}`)
      .set('authorization', bearer(other.accessToken));
    expect(foreign.status).toBe(404);
    expect((await me(watch.accessToken)).status).toBe(200);

    const revoke = () =>
      http(app).delete(`/v1/devices/${watch.deviceId}`).set('authorization', bearer(phone.accessToken));
    expect((await revoke()).status).toBe(204);
    expect(code(await me(watch.accessToken))).toBe('device_revoked');
    await expectRefreshRefused(watch.refreshToken);
    await expectAuthRefuses(watch.accessToken);
    // The revoking phone's session is untouched.
    expect((await me(phone.accessToken)).status).toBe(200);
    expect((await revoke()).status).toBe(404);
    const list = await http(app).get('/v1/devices').set('authorization', bearer(phone.accessToken));
    expect(DeviceList.parse(list.body).items).toEqual([]);
  });

  it('locks out the Watch and refuses pending codes once the account deletion is requested', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    const pending = await link(phone);
    const res = await http(app)
      .delete('/v1/me')
      .set('authorization', bearer(phone.accessToken))
      .send({ confirmation: 'DELETE' });
    expect(res.status).toBe(202);
    expect(code(await me(watch.accessToken))).toBe('device_revoked');
    expect(code(await exchange(pending))).toBe('link_code_invalid');
  });

  it('throttles the exchange per client IP', async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt <= DEVICE_EXCHANGE_LIMIT; attempt++) {
      const res = await http(app)
        .post('/v1/devices/exchange')
        .set('x-enduva-client-ip', '203.0.113.7')
        .set('x-enduva-internal-secret', INTERNAL_SECRET)
        .send({ code: 'B'.repeat(43) });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, DEVICE_EXCHANGE_LIMIT).every((status) => status === 400)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
  // ADR-0010 → Ending sessions at Auth: the revocation is mirrored at Auth before it commits, and the worker ends the
  // Watch's session with its stored refresh token, then drops the mirror entry.
  it('mirrors a Watch revocation at Auth, and the worker ends its session and cleans up', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    const sessionId = decodeJwt(watch.accessToken)['session_id'] as string;
    const secret = async () =>
      (
        await admin.execute<{ pending: boolean }>(
          sql`select end_requested_at is not null as pending from app.device_session_secrets
              where device_id = ${watch.deviceId}`,
        )
      ).rows[0];
    expect(await secret()).toEqual({ pending: false });

    const res = await http(app).delete(`/v1/devices/${watch.deviceId}`).set('authorization', bearer(phone.accessToken));
    expect(res.status).toBe(204);
    expect(await secret()).toEqual({ pending: true });
    const mirrored = async () => {
      const found = await supabase.getUser(phone.userId);
      return found === 'not_found' ? [] : mirroredSessions(found);
    };
    expect(await mirrored()).toContain(sessionId);

    const errors: unknown[] = [];
    const { ended } = await runSessionEnds({ db: worker, auth: supabase, key: SECRET_KEY }, (e) => errors.push(e));
    expect(errors).toEqual([]);
    expect(ended).toBeGreaterThanOrEqual(1);
    expect(await secret()).toBeUndefined();
    expect(await mirrored()).not.toContain(sessionId);
    await expectRefreshRefused(watch.refreshToken);
  });

  // The same against a live Auth session: the end is stamped directly, so the old SQL trigger (which deletes the Auth
  // session on revocation until the cutover) doesn't run first.
  it('ends a live Watch session at Auth, keeping the rotated token when the logout fails', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    const ciphertext = async () =>
      (
        await admin.execute<{ c: string }>(
          sql`select refresh_token_ciphertext as c from app.device_session_secrets where device_id = ${watch.deviceId}`,
        )
      ).rows[0]?.c;
    const stored = await ciphertext();
    await admin.execute(
      sql`update app.device_session_secrets set end_requested_at = now() where device_id = ${watch.deviceId}`,
    );
    const errors: unknown[] = [];
    // Auth's logout fails once: the refreshed (rotated) token is kept for the retry.
    const flaky = Object.assign(Object.create(supabase) as SupabaseAuth, { logout: () => Promise.resolve(false) });
    const first = await runSessionEnds({ db: worker, auth: flaky, key: SECRET_KEY }, (e) => errors.push(e));
    expect(first.waiting).toBeGreaterThanOrEqual(1);
    const rotated = await ciphertext();
    expect(rotated).toBeDefined();
    expect(rotated).not.toBe(stored);
    // The retry ends the session with the kept token.
    await runSessionEnds({ db: worker, auth: supabase, key: SECRET_KEY }, (e) => errors.push(e));
    expect(errors).toEqual([]);
    expect(await ciphertext()).toBeUndefined();
    await expectRefreshRefused(watch.refreshToken);
    await expectAuthRefuses(watch.accessToken);
  });

  it('ends a live Watch session whose Watch refreshed after the token was stored', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    // The Watch refreshes on its own: the stored token is now an older one of the same session.
    const response = await refreshAt(watch.refreshToken);
    expect(response.status).toBe(200);
    const current = ((await response.json()) as { refresh_token: string }).refresh_token;
    await admin.execute(
      sql`update app.device_session_secrets set end_requested_at = now() where device_id = ${watch.deviceId}`,
    );
    const errors: unknown[] = [];
    await runSessionEnds({ db: worker, auth: supabase, key: SECRET_KEY }, (e) => errors.push(e));
    expect(errors).toEqual([]);
    await expectRefreshRefused(current);
  });

  // ADR-0010 → Restores: what Auth recorded comes back into the database.
  it('reconciles deletions marked and sessions revoked at Auth into the database', async () => {
    const marked = await user();
    expect((await me(marked.accessToken)).status).toBe(200);
    await markDeletionAtAuth(supabase, marked.userId, new Date());
    const phone = await user();
    const watch = await linkWatch(phone);
    const watchSession = decodeJwt(watch.accessToken)['session_id'] as string;
    // A revocation the restored database no longer has.
    await mirrorEndedSessions(supabase, phone.userId, [watchSession]);

    const result = await reconcileFromAuth(worker, supabase);
    expect(result.marked).toBeGreaterThanOrEqual(1);
    expect(result.sessions).toBeGreaterThanOrEqual(1);
    const { rows } = await admin.execute(sql`select from app.account_deletions where user_id = ${marked.userId}`);
    expect(rows).toHaveLength(1);
    expect(code(await me(watch.accessToken))).toBe('device_revoked');
    const ended = await admin.execute(sql`select from app.ended_sessions where session_id = ${watchSession}`);
    expect(ended.rows).toHaveLength(1);
    // The phone itself is untouched.
    expect((await me(phone.accessToken)).status).toBe(200);
  });
});
