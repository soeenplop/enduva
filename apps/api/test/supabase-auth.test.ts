// How the Supabase Auth client classifies Auth's answers (ADR-0010 → Session check): only definitive refusals deny,
// outages are transient, anything else is unexpected. Against a stand-in HTTP server.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AuthAdminError, SupabaseAuth } from '../src/auth/supabase-auth.js';

let reply: { status: number; body?: unknown } = { status: 200 };
let server: Server;
let auth: SupabaseAuth;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    response.writeHead(reply.status, { 'content-type': 'application/json' });
    response.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  auth = new SupabaseAuth(`http://127.0.0.1:${(server.address() as AddressInfo).port}/auth/v1`, 'sb_secret_test');
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const USER = '0000000a-0000-4000-8000-00000000000a';
const userBody = { id: USER, email: 'a@example.com', app_metadata: {}, identities: [] };

describe('SupabaseAuth', () => {
  it.each([
    [200, userBody, 'ok'],
    [401, { error_code: 'bad_jwt' }, 'denied'],
    [403, { error_code: 'session_not_found' }, 'denied'],
    [403, { error_code: 'user_banned' }, 'denied'],
    [403, { error_code: 'something_new' }, 'unexpected'],
    [404, { error_code: 'user_not_found' }, 'unexpected'],
    [429, {}, 'unavailable'],
    [503, {}, 'unavailable'],
    [200, { nope: true }, 'unexpected'],
  ])('classifies GET /user %i %j as %s', async (status, body, kind) => {
    reply = { status, body };
    expect((await auth.checkUser('token')).kind).toBe(kind);
  });

  it('is unavailable when Auth cannot be reached', async () => {
    const down = new SupabaseAuth('http://127.0.0.1:1/auth/v1', 'sb_secret_test');
    expect(await down.checkUser('token')).toEqual({ kind: 'unavailable' });
    expect(await down.refresh('token')).toEqual({ kind: 'unavailable' });
    expect(await down.logout('token')).toBe(false);
  });

  it('counts a user as gone only on user_not_found', async () => {
    reply = { status: 404, body: { error_code: 'user_not_found' } };
    expect(await auth.getUser(USER)).toBe('not_found');
    reply = { status: 404, body: { message: 'no route' } };
    await expect(auth.getUser(USER)).rejects.toBeInstanceOf(AuthAdminError);
    reply = { status: 200, body: { ...userBody, banned_until: '2999-01-01T00:00:00Z' } };
    expect(await auth.getUser(USER)).toMatchObject({ id: USER, banned: true });
  });

  it.each([
    [400, { error_code: 'refresh_token_not_found' }, 'invalid'],
    [400, { error_code: 'refresh_token_already_used' }, 'invalid'],
    [400, { error_code: 'session_not_found' }, 'invalid'],
    [400, { error_code: 'validation_failed' }, 'unavailable'],
    [403, { error_code: 'user_banned' }, 'unavailable'],
    [500, {}, 'unavailable'],
    [200, { access_token: 'a', refresh_token: 'r' }, 'ok'],
  ])('classifies a refresh %i %j as %s', async (status, body, kind) => {
    reply = { status, body };
    expect((await auth.refresh('token')).kind).toBe(kind);
  });

  it.each([
    [204, undefined, true],
    [403, 'session_not_found', true],
    [404, 'user_not_found', true],
    [401, 'bad_jwt', false],
    [403, 'user_banned', false],
    [401, undefined, false],
    [500, undefined, false],
  ])('treats a logout answer %i %s as ended: %s', async (status, errorCode, ended) => {
    reply = { status, body: errorCode === undefined ? undefined : { error_code: errorCode } };
    expect(await auth.logout('token')).toBe(ended);
  });
});
