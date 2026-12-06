/** A Supabase Auth session minted for the Watch (ADR-0005). `expiresAt` is the access token's expiry. */
export interface MintedSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

/** Minting failed: Auth refused or couldn't be reached. Carries the HTTP status only, never a key, token or body. */
export class SessionMintError extends Error {
  override readonly name = 'SessionMintError';

  constructor(readonly status: number) {
    super(`Supabase Auth session mint failed with status ${status}`);
  }
}

const TIMEOUT_MS = 10_000;

/**
 * Mints a new Supabase Auth session for an account (ADR-0005 → Minting): Auth's Admin API generates a magic link
 * (no email is sent) and the returned one-time token hash is verified at once, which creates a session with its own
 * `session_id` and refresh token. The secret key and the token hash never leave the server, and nothing is logged.
 */
export class SessionMinter {
  constructor(
    private readonly supabaseUrl: string,
    private readonly secretKey: string,
  ) {}

  async mint(email: string): Promise<MintedSession> {
    const link = await this.post('admin/generate_link', { type: 'magiclink', email }, true);
    const tokenHash = (link as Record<string, unknown>)['hashed_token'];
    if (typeof tokenHash !== 'string' || tokenHash.length === 0) throw new SessionMintError(502);
    const session = (await this.post('verify', { type: 'magiclink', token_hash: tokenHash }, false)) as Record<
      string,
      unknown
    >;
    const { access_token: accessToken, refresh_token: refreshToken, expires_at: expiresAt } = session;
    if (
      typeof accessToken !== 'string' ||
      accessToken.length === 0 ||
      typeof refreshToken !== 'string' ||
      refreshToken.length === 0 ||
      typeof expiresAt !== 'number'
    )
      throw new SessionMintError(502);
    return { accessToken, refreshToken, expiresAt: new Date(expiresAt * 1000) };
  }

  /** Ends a minted session at Auth again (`logout`, this session only). Best effort: never throws. */
  async end(accessToken: string): Promise<void> {
    try {
      const response = await fetch(`${this.supabaseUrl}/auth/v1/logout?scope=local`, {
        method: 'POST',
        headers: { apikey: this.secretKey, authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
    } catch {
      // The session then stays at Auth unregistered, but its tokens were never returned and are dropped with this
      // request, so nobody can use them.
    }
  }

  private async post(path: string, body: Record<string, unknown>, admin: boolean): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.supabaseUrl}/auth/v1/${path}`, {
        method: 'POST',
        headers: {
          apikey: this.secretKey,
          ...(admin ? { authorization: `Bearer ${this.secretKey}` } : {}),
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new SessionMintError(503);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new SessionMintError(response.status);
    }
    try {
      return await response.json();
    } catch {
      throw new SessionMintError(502);
    }
  }
}
