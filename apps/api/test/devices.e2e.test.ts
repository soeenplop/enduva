// Watch device session (task 2.8a, ADR-0005) against the LOCAL Supabase stack: link codes are single-use, expire and
// are replaced; the exchange mints a separate, registered session that refreshes on its own; a Watch can't link; the
// Watch limit holds; and phone sign-out (revoke-all), single revocation and account deletion all lock the Watch out
// with `device_revoked`, also after a refresh at Auth.
import { createDatabase, type Database } from '@enduva/db';
import { DEVICE_MAX_WATCHES, DeviceLink, DeviceList, DeviceSession, Problem } from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { decodeJwt } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DEVICE_EXCHANGE_LIMIT } from '../src/devices/devices.controller.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { sharedPrivacyLogUrl } from './privacy-log-standin.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: devices e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

describe.skipIf(auth === undefined)('Watch device session (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  const created: string[] = [];
  let ip = 0;
  const INTERNAL_SECRET = 'internal-client-ip-secret-for-tests-0123456789';

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
        PRIVACY_LOG_DATABASE_URL: await sharedPrivacyLogUrl(),
        INTERNAL_CLIENT_IP_SECRET: INTERNAL_SECRET,
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await admin?.$client.end();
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

  async function refresh(refreshToken: string): Promise<string> {
    const response = await fetch(`${auth!.issuer}/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: auth!.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { access_token: string }).access_token;
  }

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

  it('locks the Watch out after the phone signs out, also after a refresh', async () => {
    const phone = await user();
    const watch = await linkWatch(phone);
    const pending = await link(phone);

    const res = await http(app).post('/v1/devices/revoke-all').set('authorization', bearer(phone.accessToken));
    expect(res.status).toBe(204);

    for (const token of [watch.accessToken, await refresh(watch.refreshToken)]) {
      const refused = await me(token);
      expect(refused.status).toBe(401);
      expect(code(refused)).toBe('device_revoked');
    }
    // Pending codes are gone, and the phone's own (unregistered) session stays usable until it signs out at Auth.
    expect(code(await exchange(pending))).toBe('link_code_invalid');
    expect((await me(phone.accessToken)).status).toBe(200);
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
});
