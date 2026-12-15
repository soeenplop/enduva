import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { decodeJwt } from 'jose';

import { localUrl } from '../../../packages/db/scripts/local.mjs';

// The LOCAL stack only (`pnpm --filter @enduva/db db:start` + `db:reset`), never a hosted project: the application
// database (db/compose.yaml), and Auth and Storage from the local Supabase stack, whose URLs and keys come from
// `supabase status`. Users are synthetic.

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

/** The application database as the API's and the worker's login, and as the superuser for fixtures. */
export const API_URL = localUrl('enduva_api_login');
export const WORKER_URL = localUrl('enduva_worker_login');
/** The catalog import jobs' login (packages/db/scripts/import-*.mjs, sync-catalog.mjs). */
export const CATALOG_URL = localUrl('food_catalog_app');
export const ADMIN_URL = localUrl();

/** Supabase's own database, for what only Auth's tables show (a session, a second identity). */
export const AUTH_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

export interface LocalAuth {
  readonly issuer: string;
  readonly publishableKey: string;
  readonly secretKey: string;
}

/**
 * The running stack's Auth URL and keys, or undefined if no stack runs: the e2e suites then skip. With
 * `E2E_REQUIRE_SUPABASE=1` (CI's Supabase-backed e2e job) a missing stack throws instead, so the suites fail rather
 * than pass with zero assertions.
 */
export function localAuth(env: NodeJS.ProcessEnv = process.env): LocalAuth | undefined {
  return requireIfAsked(discoverLocalAuth(), env);
}

/** Turns a failed discovery into an error when the environment asks for a stack. */
export function requireIfAsked<T>(found: T | undefined, env: NodeJS.ProcessEnv): T | undefined {
  if (found === undefined && env['E2E_REQUIRE_SUPABASE'] === '1')
    throw new Error('E2E_REQUIRE_SUPABASE=1, but `supabase status` found no running local stack');
  return found;
}

let discovered: { readonly auth: LocalAuth | undefined } | undefined;

/** `supabase status`, once per test process. */
function discoverLocalAuth(): LocalAuth | undefined {
  discovered ??= { auth: readLocalAuth() };
  return discovered.auth;
}

function readLocalAuth(): LocalAuth | undefined {
  try {
    const stdout = execFileSync('supabase', ['status', '--output', 'json', '--workdir', repoRoot], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
    });
    const {
      API_URL: apiUrl,
      PUBLISHABLE_KEY: publishableKey,
      SECRET_KEY: secretKey,
    } = JSON.parse(stdout) as Record<string, string | undefined>;
    if (apiUrl === undefined || publishableKey === undefined || secretKey === undefined) return undefined;
    return { issuer: `${apiUrl}/auth/v1`, publishableKey, secretKey };
  } catch {
    return undefined;
  }
}

export interface Session {
  readonly accessToken: string;
  readonly userId: string;
  readonly sessionId: string;
}

interface Call {
  readonly method: 'POST' | 'PUT' | 'DELETE';
  readonly body?: string;
  readonly admin?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

async function call(auth: LocalAuth, path: string, { method, body, admin, headers }: Call): Promise<unknown> {
  const key = admin === true ? auth.secretKey : auth.publishableKey;
  const response = await fetch(`${auth.issuer}${path}`, {
    method,
    ...(body === undefined ? {} : { body }),
    headers: { apikey: key, 'content-type': 'application/json', ...headers },
  });
  if (!response.ok) throw new Error(`Local Auth ${method} ${path}: ${response.status}`);
  return response.status === 204 ? undefined : response.json();
}

/**
 * Cloudflare's documented Turnstile test token. The local stack verifies captchas with Cloudflare's test secret
 * (supabase/config.toml), which accepts it; production secrets refuse it.
 */
export const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/** Signs in through the local Auth server (email + password), as a client would. */
export async function signIn(auth: LocalAuth, email: string, password: string): Promise<Session> {
  const body = (await call(auth, '/token?grant_type=password', {
    method: 'POST',
    body: JSON.stringify({ email, password, gotrue_meta_security: { captcha_token: TURNSTILE_TEST_TOKEN } }),
  })) as { access_token: string };
  const { sub, session_id: sessionId } = decodeJwt(body.access_token);
  return { accessToken: body.access_token, userId: String(sub), sessionId: String(sessionId) };
}

/** Creates a confirmed synthetic user through the Admin API and signs them in. */
export async function newUser(auth: LocalAuth): Promise<Session> {
  const email = `e2e-${randomUUID()}@example.com`;
  const password = randomUUID();
  await call(auth, '/admin/users', {
    method: 'POST',
    admin: true,
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  return signIn(auth, email, password);
}

export const deleteUser = (auth: LocalAuth, userId: string, soft = false) =>
  call(auth, `/admin/users/${userId}`, {
    method: 'DELETE',
    admin: true,
    body: JSON.stringify({ should_soft_delete: soft }),
  });

export const banUser = (auth: LocalAuth, userId: string) =>
  call(auth, `/admin/users/${userId}`, { method: 'PUT', admin: true, body: JSON.stringify({ ban_duration: '24h' }) });

/** Signs the session out (Auth deletes it); the access token itself stays valid until it expires. */
export const signOut = (auth: LocalAuth, session: Session) =>
  call(auth, '/logout?scope=local', { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}` } });
