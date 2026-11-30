import { randomBytes, timingSafeEqual } from 'node:crypto';
import { type AppleTokenGrant, storeAppleToken } from '@enduva/api-client';
import { deleteCookie, getCookie, getRequest, setCookie } from '@tanstack/react-start/server';
import { api } from '../api/client.server';
import { appleWebClientId, webOrigin } from '../config.server';
import { captureServerError } from '../error-tracking/server';
import { authCookie, getSession } from './session.server';

/**
 * Sign in with Apple tokens for account deletion (task 0.14). The API keeps an Apple refresh token so deleting the
 * account revokes the Apple authorization. The web server hands one over after an Apple OAuth sign-in (the provider
 * refresh token Auth returned) or after the re-auth below; the browser never sees a refresh token.
 */

/** Sends a code or refresh token to the API. Never throws: deletion falls back to the re-auth or instructions. */
export async function handOverAppleToken(accessToken: string, grant: AppleTokenGrant): Promise<boolean> {
  try {
    const res = await storeAppleToken(grant, api(accessToken));
    if (res.status === 204) return true;
    console.error('POST /v1/me/apple/tokens failed', res.status, res.data.code);
  } catch (error) {
    console.error('POST /v1/me/apple/tokens failed', error);
    captureServerError(error);
  }
  return false;
}

const STATE_MAX_AGE_S = 600;
const APPLE_AUTHORIZE = 'https://appleid.apple.com/auth/authorize';

/** Where Apple returns the re-auth: a return URL of the Services ID, and the API's `APPLE_WEB_REDIRECT_URI`. */
const returnUrl = (requestUrl: string) => new URL('/auth/apple', webOrigin(requestUrl)).href;

/**
 * The Apple authorization URL of the re-auth (authorization-code flow with the web Services ID, no scopes, so the
 * code comes back in the query). The state stays in an HttpOnly cookie of this browser for ten minutes.
 */
export function beginAppleReauth(): string {
  const state = randomBytes(24).toString('base64url');
  const { name, options } = authCookie('enduva-apple');
  setCookie(name, state, { ...options, maxAge: STATE_MAX_AGE_S });
  const url = new URL(APPLE_AUTHORIZE);
  url.search = new URLSearchParams({
    client_id: appleWebClientId(),
    redirect_uri: returnUrl(getRequest().url),
    response_type: 'code',
    response_mode: 'query',
    state,
  }).toString();
  return url.href;
}

/** Constant-time comparison of the byte forms, so a value of another UTF-8 length is a mismatch, not a throw. */
function sameState(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')];
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * `GET /auth/apple?code=…&state=…`: hands the code to the API (which redeems it with Apple) and returns to the
 * profile, which then shows whether the account can be deleted with revocation. A cancelled or foreign callback
 * changes nothing.
 */
export async function finishAppleReauth(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const { name, options } = authCookie('enduva-apple');
  const expected = getCookie(name);
  const [code, state] = [params.get('code'), params.get('state')];
  if (expected !== undefined && state !== null && sameState(expected, state) && code !== null && code.length <= 4096) {
    deleteCookie(name, options);
    const session = await getSession();
    if (session !== null) await handOverAppleToken(session.accessToken, { client: 'web', authorizationCode: code });
  }
  return new Response(null, { status: 303, headers: { location: new URL('/profile', webOrigin(request.url)).href } });
}
