import { createPrivateKey, type KeyObject } from 'node:crypto';

import { decodeJwt, SignJWT } from 'jose';

// Apple's Sign in with Apple REST API (task 0.14): exchanging an authorization code, checking a refresh token and
// revoking it (TN3194). Every call carries a client secret for the client ID the token belongs to: an ES256 JWT
// signed with the Sign in with Apple key (`.p8`), made fresh for each call and valid for five minutes, so no static
// secret is stored and none expires.

export interface AppleKey {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: KeyObject;
}

/** Apple refused a request (`invalid_grant`, `invalid_client`, …) or couldn't be reached. Carries no token. */
export class AppleAuthError extends Error {
  override readonly name = 'AppleAuthError';

  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Apple auth request failed with status ${status} (${code})`);
  }

  /** The code or token is invalid, expired, spent or not this client's: the client's fault, not a server error. */
  get invalidGrant(): boolean {
    return this.code === 'invalid_grant';
  }
}

/** Apple's OAuth error codes; anything else is logged as `unexpected_response`, so no upstream text reaches a log. */
const APPLE_ERRORS = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
]);

const SECRET_TTL_S = 300;
const TIMEOUT_MS = 10_000;

/** The `.p8` as configured: base64 of the PEM (Dokploy), or the PEM itself. */
export function applePrivateKey(value: string): KeyObject {
  const pem = value.includes('-----BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
  return createPrivateKey(pem.replaceAll('\\n', '\n'));
}

/** The client secret for `clientId`: `iss` team, `sub` client ID, `aud` Apple, `kid` the key. */
export function clientSecret(key: AppleKey, clientId: string, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: key.keyId })
    .setIssuer(key.teamId)
    .setSubject(clientId)
    .setAudience('https://appleid.apple.com')
    .setIssuedAt(iat)
    .setExpirationTime(iat + SECRET_TTL_S)
    .sign(key.privateKey);
}

export interface AppleTokens {
  readonly refreshToken: string;
  /** `sub` of the ID token: the user's Apple ID for this team. */
  readonly subject: string;
}

export class AppleAuth {
  constructor(
    private readonly key: AppleKey,
    /** `https://appleid.apple.com`; a stub server in tests. */
    private readonly baseUrl: string,
  ) {}

  /** Redeems an authorization code. `redirectUri` is required if the authorization request had one (web). */
  async exchangeCode(clientId: string, code: string, redirectUri?: string): Promise<AppleTokens> {
    const body = await this.post('/auth/token', clientId, {
      grant_type: 'authorization_code',
      code,
      ...(redirectUri === undefined ? {} : { redirect_uri: redirectUri }),
    });
    const refreshToken = body['refresh_token'];
    if (typeof refreshToken !== 'string' || refreshToken === '') throw new AppleAuthError(502, 'no_refresh_token');
    return { refreshToken, subject: subjectOf(body) };
  }

  /**
   * Checks that a refresh token is valid for `clientId` and returns its Apple subject. Apple asks to do this at most
   * once a day per token; it is called once, when a web sign-in hands over the token.
   */
  async checkRefreshToken(clientId: string, refreshToken: string): Promise<string> {
    return subjectOf(
      await this.post('/auth/token', clientId, { grant_type: 'refresh_token', refresh_token: refreshToken }),
    );
  }

  /** Revokes the refresh token, and with it the user's authorization of the app (TN3194). */
  async revoke(clientId: string, refreshToken: string): Promise<void> {
    await this.post('/auth/revoke', clientId, { token: refreshToken, token_type_hint: 'refresh_token' });
  }

  private async post(path: string, clientId: string, fields: Record<string, string>): Promise<Record<string, unknown>> {
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: await clientSecret(this.key, clientId),
      ...fields,
    });
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new AppleAuthError(503, 'unreachable');
    }
    const text = await response.text();
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = text === '' ? {} : JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null) body = parsed as Record<string, unknown>;
    } catch {
      // Not JSON: only the status counts.
    }
    if (!response.ok) {
      const code = body['error'];
      throw new AppleAuthError(
        response.status,
        typeof code === 'string' && APPLE_ERRORS.has(code) ? code : 'unexpected_response',
      );
    }
    return body;
  }
}

/**
 * The `sub` of the ID token in a token response. The response comes straight from Apple over TLS, so the ID token
 * needs no signature check here (OpenID Connect Core 3.1.3.7).
 */
function subjectOf(body: Record<string, unknown>): string {
  const idToken = body['id_token'];
  if (typeof idToken !== 'string') throw new AppleAuthError(502, 'no_id_token');
  try {
    const { sub } = decodeJwt(idToken);
    if (typeof sub === 'string' && sub !== '') return sub;
  } catch {
    // Falls through.
  }
  throw new AppleAuthError(502, 'invalid_id_token');
}
