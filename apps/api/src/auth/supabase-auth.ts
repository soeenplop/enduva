// Supabase Auth over HTTP (ADR-0010 → Replacing the `auth` couplings): the only way the API and the worker learn about
// sessions and users now that they no longer read Supabase's `auth` schema. Keys, tokens and response bodies are never
// logged or put into errors.

/** The parts of a Supabase Auth user the API uses. */
export interface AuthUser {
  readonly id: string;
  readonly email: string | null;
  /** `app_metadata`, written only through the Admin API. */
  readonly appMetadata: Readonly<Record<string, unknown>>;
  /** The `sub` of the user's Apple identity (its provider ID), or null without one. */
  readonly appleSubject: string | null;
  /** A ban that is still in force. */
  readonly banned: boolean;
  /** When Auth created the user (epoch ms), or null if Auth didn't say. */
  readonly createdAt: number | null;
}

/** `GET /auth/v1/user` with a user's own token. */
export type UserCheck =
  | { readonly kind: 'ok'; readonly user: AuthUser }
  /** Auth refused the token for good: its session is gone, the user is gone or banned, or the token is bad. */
  | { readonly kind: 'denied' }
  /** Network error, timeout, `5xx` or `429`: no verdict. */
  | { readonly kind: 'unavailable' }
  /** Anything else (another status, an unreadable body): no verdict, and worth a report. */
  | { readonly kind: 'unexpected'; readonly status: number };

/** A refresh-token grant. */
export type RefreshResult =
  | { readonly kind: 'ok'; readonly accessToken: string; readonly refreshToken: string }
  /** Auth refused the refresh token for good (used, revoked, not found, or its session is gone). */
  | { readonly kind: 'invalid' }
  | { readonly kind: 'unavailable' };

/** A Supabase Auth Admin API call failed. Carries the HTTP status only: never the key, the URL or the body. */
export class AuthAdminError extends Error {
  override readonly name = 'AuthAdminError';

  constructor(readonly status: number) {
    super(`Supabase Auth admin request failed with status ${status}`);
  }
}

const TIMEOUT_MS = 10_000;
/** The per-request session check waits less: it is on every request's path (ADR-0010 → Session check). */
const USER_CHECK_TIMEOUT_MS = 3_000;
const DENIED_CODES = new Set(['session_not_found', 'user_not_found', 'user_banned', 'bad_jwt', 'no_authorization']);
/** The session or user is gone at Auth: its end is confirmed. */
const GONE_CODES = new Set(['session_not_found', 'user_not_found']);
/** A refresh refused for good. Not `user_banned`: a ban leaves the session intact, to come back with the unban. */
const INVALID_REFRESH_CODES = new Set([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
]);

const transient = (status: number) => status === 429 || status >= 500;

/** The `error_code` of a Supabase Auth error body (reads, and so ends, the body). */
async function errorCode(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['error_code'] : undefined;
  } catch {
    return undefined;
  }
}

const createdAt = (identity: Record<string, unknown>) =>
  typeof identity['created_at'] === 'string' ? identity['created_at'] : '';

/** Reads the user fields the API uses from a Supabase Auth user object, or undefined if it isn't one. */
export function parseAuthUser(body: unknown, now = Date.now()): AuthUser | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const user = body as Record<string, unknown>;
  if (typeof user['id'] !== 'string') return undefined;
  const metadata = user['app_metadata'];
  const identities = Array.isArray(user['identities']) ? (user['identities'] as unknown[]) : [];
  const apple = identities
    .filter((identity): identity is Record<string, unknown> => typeof identity === 'object' && identity !== null)
    .filter((identity) => identity['provider'] === 'apple')
    .sort((a, b) => createdAt(a).localeCompare(createdAt(b)))[0];
  const appleSubject = apple === undefined ? null : identitySubject(apple);
  const bannedUntil = typeof user['banned_until'] === 'string' ? Date.parse(user['banned_until']) : Number.NaN;
  return {
    id: user['id'],
    email: typeof user['email'] === 'string' && user['email'] !== '' ? user['email'] : null,
    appMetadata: typeof metadata === 'object' && metadata !== null ? (metadata as Record<string, unknown>) : {},
    appleSubject,
    banned: Number.isFinite(bannedUntil) && bannedUntil > now,
    createdAt: typeof user['created_at'] === 'string' ? nullIfNaN(Date.parse(user['created_at'])) : null,
  };
}

function nullIfNaN(value: number): number | null {
  return Number.isNaN(value) ? null : value;
}

/** An identity's provider ID: `identity_data.sub`, as `auth.identities.provider_id` held it, else its `id`. */
function identitySubject(identity: Record<string, unknown>): string | null {
  const data = identity['identity_data'];
  const sub = typeof data === 'object' && data !== null ? (data as Record<string, unknown>)['sub'] : undefined;
  if (typeof sub === 'string' && sub !== '') return sub;
  return typeof identity['id'] === 'string' && identity['id'] !== '' ? identity['id'] : null;
}

/**
 * Supabase Auth at `baseUrl` (`https://<project-ref>.supabase.co/auth/v1`), with the project's secret key as `apikey`
 * (and as the bearer of Admin API calls).
 */
export class SupabaseAuth {
  constructor(
    private readonly baseUrl: string,
    private readonly secretKey: string,
  ) {}

  /** `GET /user` with the user's own access token: the session and the user still exist and aren't banned. */
  async checkUser(accessToken: string): Promise<UserCheck> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/user`, {
        headers: { apikey: this.secretKey, authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(USER_CHECK_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unavailable' };
    }
    if (response.ok) {
      const user = parseAuthUser(await response.json().catch(() => undefined));
      return user === undefined ? { kind: 'unexpected', status: response.status } : { kind: 'ok', user };
    }
    if (transient(response.status)) {
      await response.body?.cancel();
      return { kind: 'unavailable' };
    }
    const code = await errorCode(response);
    if (response.status === 401 || (response.status === 403 && typeof code === 'string' && DENIED_CODES.has(code)))
      return { kind: 'denied' };
    return { kind: 'unexpected', status: response.status };
  }

  /** The user, or `'not_found'` only if Auth says `user_not_found` (any other `404`, e.g. a wrong URL, throws). */
  async getUser(userId: string): Promise<AuthUser | 'not_found'> {
    const response = await this.admin('GET', `/admin/users/${encodeURIComponent(userId)}`);
    if (response.ok) {
      const user = parseAuthUser(await response.json().catch(() => undefined));
      if (user === undefined) throw new AuthAdminError(502);
      return user;
    }
    const code = await errorCode(response);
    if (response.status === 404 && code === 'user_not_found') return 'not_found';
    throw new AuthAdminError(response.status);
  }

  /**
   * Admin update of the user (`app_metadata`, `ban_duration`). Auth merges `app_metadata` by top-level key, so a key
   * not named stays as it is.
   */
  async updateUser(userId: string, body: Readonly<Record<string, unknown>>): Promise<void> {
    const response = await this.admin('PUT', `/admin/users/${encodeURIComponent(userId)}`, body);
    await response.body?.cancel();
    if (!response.ok) throw new AuthAdminError(response.status);
  }

  /** One page of users (1-based), at most `perPage`. */
  async listUsers(page: number, perPage: number): Promise<AuthUser[]> {
    const response = await this.admin('GET', `/admin/users?page=${page}&per_page=${perPage}`);
    if (!response.ok) {
      await response.body?.cancel();
      throw new AuthAdminError(response.status);
    }
    const body = (await response.json().catch(() => undefined)) as { users?: unknown } | undefined;
    if (!Array.isArray(body?.users)) throw new AuthAdminError(502);
    return body.users.map((user) => {
      const parsed = parseAuthUser(user);
      if (parsed === undefined) throw new AuthAdminError(502);
      return parsed;
    });
  }

  /** Every user, page by page. */
  async *allUsers(perPage = 500): AsyncGenerator<AuthUser> {
    for (let page = 1; ; page += 1) {
      const users = await this.listUsers(page, perPage);
      yield* users;
      if (users.length < perPage) return;
    }
  }

  /**
   * Hard-deletes the user. A `404` counts as done (so a retried purge succeeds) only if Auth says `user_not_found`.
   */
  async deleteUser(userId: string): Promise<void> {
    const response = await this.admin('DELETE', `/admin/users/${encodeURIComponent(userId)}`, {
      should_soft_delete: false,
    });
    if (response.ok) {
      await response.body?.cancel();
      return;
    }
    const code = await errorCode(response);
    if (response.status === 404 && code === 'user_not_found') return;
    throw new AuthAdminError(response.status);
  }

  /**
   * Ends the token's own session at Auth (`logout?scope=local`). True once the session is gone: Auth ended it, or it
   * answered `session_not_found` / `user_not_found`. False otherwise (an outage, an expired token, a ban): the caller
   * keeps the session in the revocation mirror and tries again later.
   */
  async logout(accessToken: string): Promise<boolean> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: this.secretKey, authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return false;
    }
    if (response.ok) {
      await response.body?.cancel();
      return true;
    }
    if (transient(response.status)) {
      await response.body?.cancel();
      return false;
    }
    // Only a typed answer that the session or user is gone confirms the end. An expired or otherwise invalid JWT, or a
    // ban, is refused before logout runs, and the session's refresh token may still work.
    const code = await errorCode(response);
    return typeof code === 'string' && GONE_CODES.has(code);
  }

  /** The refresh-token grant: new tokens of the same session, or a definitive refusal. */
  async refresh(refreshToken: string): Promise<RefreshResult> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: this.secretKey, 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unavailable' };
    }
    if (response.ok) {
      const body = (await response.json().catch(() => undefined)) as Record<string, unknown> | undefined;
      const accessToken = body?.['access_token'];
      const next = body?.['refresh_token'];
      if (typeof accessToken === 'string' && accessToken !== '' && typeof next === 'string' && next !== '')
        return { kind: 'ok', accessToken, refreshToken: next };
      return { kind: 'unavailable' };
    }
    if (transient(response.status)) {
      await response.body?.cancel();
      return { kind: 'unavailable' };
    }
    const code = await errorCode(response);
    return typeof code === 'string' && INVALID_REFRESH_CODES.has(code) ? { kind: 'invalid' } : { kind: 'unavailable' };
  }

  private async admin(method: string, path: string, body?: unknown): Promise<Response> {
    try {
      return await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          apikey: this.secretKey,
          authorization: `Bearer ${this.secretKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AuthAdminError(503);
    }
  }
}
