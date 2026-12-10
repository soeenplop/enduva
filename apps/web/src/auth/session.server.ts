import { randomBytes } from 'node:crypto';
import { deleteCookie, getCookie, getCookies, getRequest, setCookie } from '@tanstack/react-start/server';
import { webOrigin } from '../config.server';
import { type AuthSession, refreshSession } from './gotrue.server';

/**
 * Sessions live in cookies only the web server reads: `HttpOnly`, `SameSite=Lax`, and `Secure` with the `__Host-`
 * prefix whenever the app is served over https. They hold the access token, the refresh token and the access token's
 * expiry. The web server never trusts the access token itself: it only forwards it to the API, which verifies it on
 * every request (02-architecture.md, Authentication).
 *
 * Only sign-ins write the active login pointer and the two fixed slots of initial tokens. Refreshes write a
 * separate cookie named for the login ID. A late refresh, including a refusal, can only affect its own login,
 * even if its original sign-in slot now holds another login.
 *
 * Sign-out also writes a marker named for the login ID, which takes precedence over any tokens that arrive later.
 * Older sign-outs cannot overwrite that marker. An older explicit sign-out can still delete a newer login's
 * initial tokens if the newer login has already reused its slot. It cannot change the active login or revive one.
 * This is local browser state: the protection relies on the browser retaining the marker and accepting the cookies.
 *
 * Requests prune inactive generation cookies they see. Overlapping refreshes from one login share one cookie;
 * responses delayed across multiple logins can temporarily add one per old login until the next request.
 * Each token cookie is capped at SESSION_COOKIE_MAX_BYTES to fit the browser's per-cookie limit.
 */

const MAX_AGE_S = 60 * 60 * 24 * 30;
/** Refresh this long before the access token expires, so a token never runs out on its way to the API. */
const REFRESH_MARGIN_S = 60;
/** Name and value of one session cookie; below the 4096 bytes every browser must accept (RFC 6265, 6.1). */
export const SESSION_COOKIE_MAX_BYTES = 3_800;

type Slot = 'a' | 'b';

/** An auth cookie: `__Host-` prefixed and `Secure` when the app's origin is https. */
export function authCookie(name: string) {
  const secure = new URL(webOrigin(getRequest().url)).protocol === 'https:';
  return {
    name: secure ? `__Host-${name}` : name,
    options: { httpOnly: true, secure, sameSite: 'lax', path: '/' } as const,
  };
}

const loginCookie = () => authCookie('enduva-login');
const slotCookie = (slot: Slot) => authCookie(`enduva-session-${slot}`);
const refreshCookie = (loginId: string) => authCookie(`enduva-refresh-${loginId}`);
const endedCookie = (loginId: string) => authCookie(`enduva-ended-${loginId}`);
const GENERATION_COOKIE = /^(?:__Host-)?enduva-(?:refresh|ended)-([A-Za-z0-9_-]{16})$/;
const AUTH_COOKIE = /^(?:__Host-)?enduva-login$/;

export function encodeSession({ accessToken, refreshToken, expiresAt }: AuthSession): string {
  return Buffer.from(JSON.stringify([accessToken, refreshToken, expiresAt])).toString('base64url');
}

export function decodeSession(value: string | undefined): AuthSession | null {
  if (value === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 3) return null;
    const [accessToken, refreshToken, expiresAt] = parsed as unknown[];
    if (typeof accessToken !== 'string' || typeof refreshToken !== 'string' || typeof expiresAt !== 'number')
      return null;
    return { accessToken, refreshToken, expiresAt };
  } catch {
    return null;
  }
}

/** A cookie value `<login ID>.<rest>`, split; undefined unless the ID is well-formed. */
function tagged(value: string | undefined): { loginId: string; rest: string } | undefined {
  const match = /^([A-Za-z0-9_-]{16})\.(.+)$/.exec(value ?? '');
  return match?.[1] === undefined || match[2] === undefined ? undefined : { loginId: match[1], rest: match[2] };
}

interface Active {
  readonly slot: Slot;
  readonly loginId: string;
}

interface RequestSession {
  /** The login this request's cookies named as active, if any (also when its session is gone). */
  readonly active: Active | undefined;
  readonly session: AuthSession | null;
}

/** One lookup (and at most one refresh) per request, however many server functions a page runs. */
const perRequest = new WeakMap<Request, Promise<RequestSession>>();

function requestSession(): Promise<RequestSession> {
  const request = getRequest();
  let current = perRequest.get(request);
  if (current === undefined) {
    current = loadSession();
    perRequest.set(request, current);
  }
  return current;
}

/** This request's session, refreshed if it is about to expire; null when signed out. */
export async function getSession(): Promise<AuthSession | null> {
  return (await requestSession()).session;
}

function readActive(): Active | undefined {
  const match = /^([ab])\.([A-Za-z0-9_-]{16})$/.exec(getCookie(loginCookie().name) ?? '');
  const [, slot, loginId] = match ?? [];
  return (slot === 'a' || slot === 'b') && loginId !== undefined ? { slot, loginId } : undefined;
}

/** Read the generation marker first, with support for sign-outs recorded before the cookie names changed. */
function endedFor({ slot, loginId }: Active): string | undefined {
  const marker = getCookie(endedCookie(loginId).name);
  if (marker !== undefined) return marker;
  const legacy = tagged(getCookie(authCookie(`enduva-ended-${slot}`).name));
  return legacy?.loginId === loginId ? legacy.rest : undefined;
}

function readSlot({ slot, loginId }: Active): string | undefined {
  const initial = tagged(getCookie(slotCookie(slot).name));
  return initial?.loginId === loginId ? initial.rest : undefined;
}

async function loadSession(): Promise<RequestSession> {
  const names = Object.keys(getCookies());
  // Without any auth cookie, a signed-out page needs no auth configuration.
  const active = names.some((name) => AUTH_COOKIE.test(name)) ? readActive() : undefined;
  for (const name of names) {
    const loginId = GENERATION_COOKIE.exec(name)?.[1];
    if (loginId !== undefined && loginId !== active?.loginId) {
      const cookie = authCookie(name.replace(/^__Host-/, ''));
      if (cookie.name === name) deleteCookie(name, cookie.options);
    }
  }
  if (active === undefined) return { active, session: null };
  const cookie = refreshCookie(active.loginId);
  const updated = getCookie(cookie.name);
  if (endedFor(active) !== undefined) {
    if (updated !== undefined) deleteCookie(cookie.name, cookie.options);
    return { active, session: null };
  }
  const stored = decodeSession(updated ?? readSlot(active));
  if (stored === null) return { active, session: null };
  if (stored.expiresAt - Date.now() / 1000 > REFRESH_MARGIN_S) return { active, session: stored };
  try {
    const refreshed = await refreshSession(stored.refreshToken);
    if (refreshed.ok) {
      if (storeSession(cookie, encodeSession(refreshed.value))) return { active, session: refreshed.value };
      // Too large to store: signing out cleanly beats a cookie the browser would drop.
      console.error('Refreshed session exceeds the cookie budget; signing out');
      dropTokens(active);
      return { active, session: null };
    }
    // A refresh token Auth refuses (revoked, reused, signed out) ends this login. Rate limits and outages don't: the
    // next request tries again.
    if (refreshed.status !== 429 && refreshed.status < 500) dropTokens(active);
    return { active, session: null };
  } catch {
    return { active, session: null };
  }
}

/** Writes a token cookie if it fits within the browser's per-cookie budget. */
function storeSession({ name, options }: ReturnType<typeof authCookie>, value: string): boolean {
  if (name.length + 1 + value.length > SESSION_COOKIE_MAX_BYTES) return false;
  setCookie(name, value, { ...options, maxAge: MAX_AGE_S });
  return true;
}

function deleteSlot(slot: Slot): void {
  const { name, options } = slotCookie(slot);
  deleteCookie(name, options);
}

/** Suppress the initial tokens without deleting a fixed slot a newer login may now use. */
function dropTokens({ loginId }: Active): void {
  const { name, options } = refreshCookie(loginId);
  setCookie(name, 'dropped', { ...options, maxAge: MAX_AGE_S });
}

/** Whether this request came from a browser with a login that wasn't signed out, whatever state its session is in. */
export async function hasLogin(): Promise<boolean> {
  const { active } = await requestSession();
  return active !== undefined && endedFor(active) === undefined;
}

/**
 * A new sign-in: a new login ID in the slot the request's active login doesn't use becomes the active one, and the
 * previous login's slot is cleared. False (and nothing changed) if the session is too large for its cookie; the
 * caller reports the sign-in as failed.
 */
export async function startLogin(session: AuthSession): Promise<boolean> {
  const previous = (await requestSession()).active;
  const next: Active = { slot: previous?.slot === 'a' ? 'b' : 'a', loginId: randomBytes(12).toString('base64url') };
  if (!storeSession(slotCookie(next.slot), `${next.loginId}.${encodeSession(session)}`)) {
    console.error('Session exceeds the cookie budget; sign-in refused');
    return false;
  }
  const { name, options } = loginCookie();
  setCookie(name, `${next.slot}.${next.loginId}`, { ...options, maxAge: MAX_AGE_S });
  if (previous !== undefined) {
    deleteSlot(previous.slot);
    const refresh = refreshCookie(previous.loginId);
    if (getCookie(refresh.name) !== undefined) deleteCookie(refresh.name, refresh.options);
    const ended = endedCookie(previous.loginId);
    if (getCookie(ended.name) !== undefined) deleteCookie(ended.name, ended.options);
  }
  perRequest.set(getRequest(), Promise.resolve({ active: next, session }));
  return true;
}

/**
 * Drops the session this request started with after the API or Auth refused it, using a generation-specific cookie.
 */
export async function dropSession(): Promise<void> {
  const { active } = await requestSession();
  if (active !== undefined) dropTokens(active);
  perRequest.set(getRequest(), Promise.resolve({ active, session: null }));
}

/**
 * Sign-out clears this generation's refreshed tokens and any matching initial tokens in the request. The marker
 * records the result for retries and the pointer stays available to identify the current generation.
 */
export async function endSession(revoked: boolean): Promise<void> {
  const { active } = await requestSession();
  if (active !== undefined) {
    if (readSlot(active) !== undefined) deleteSlot(active.slot);
    const refresh = refreshCookie(active.loginId);
    deleteCookie(refresh.name, refresh.options);
    const { name, options } = endedCookie(active.loginId);
    setCookie(name, revoked ? 'revoked' : 'local', { ...options, maxAge: MAX_AGE_S });
  }
  perRequest.set(getRequest(), Promise.resolve({ active, session: null }));
}

/** Whether the active login was signed out on this device only (Auth didn't confirm), per its generation marker. */
export async function endedLocally(): Promise<boolean> {
  const { active } = await requestSession();
  return active !== undefined && endedFor(active) === 'local';
}
