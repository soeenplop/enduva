import { signOutSession } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { turnstileSiteKey } from '../config.server';
import { captureServerError } from '../error-tracking/server';
import { getLocale } from '../paraglide/runtime.js';
import { readClaims } from './claims';
import * as gotrue from './gotrue.server';
import { serverErrors, sessionMiddleware } from './middleware';
import { applyProfileLocale } from './locale.server';
import { beginOAuth } from './oauth.server';
import { type AuthOutcome, emailFlowOutcome, fail, linkOutcome, ok, signInOutcome, signUpOutcome } from './outcomes';
import { dropSession, endedLocally, endSession, hasLogin, startLogin } from './session.server';

export type { AuthError, AuthOutcome } from './outcomes';

/**
 * Sign-in, sign-up and sign-out as server functions: the browser posts the form here, the web server talks to Auth
 * and keeps the session in its HttpOnly cookies. Start's default CSRF middleware refuses cross-site calls (README,
 * Sign-in). What the browser learns from Auth's answers is decided in ./outcomes: never whether an account exists.
 */

/**
 * Starts the login in the profile's language, or ends the new session at Auth if its cookie would be too large
 * (false).
 */
async function keepLogin(session: gotrue.AuthSession): Promise<boolean> {
  if (await startLogin(session)) {
    await applyProfileLocale(session.accessToken);
    return true;
  }
  await gotrue.endUnusedSession(session, 'oversized');
  return false;
}

/** Auth unreachable or misconfigured: logged here, generic for the browser. */
async function guarded<T>(name: string, run: () => Promise<T>, unavailable: T): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.error(`${name} failed`, error);
    captureServerError(error);
    return unavailable;
  }
}

const credentials = z.object({
  email: z.email().max(254),
  // bcrypt reads at most 72 bytes; Auth refuses longer passwords.
  password: z.string().min(1).max(72),
  captchaToken: z.string().min(1).max(4096),
});

/** The signed-in user (account ID and email), for the page chrome, or null. A cookie that isn't a JWT is dropped. */
export const getViewer = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .handler(async ({ context }) => {
    if (context.session === null) return null;
    const claims = readClaims(context.session.accessToken);
    if (claims === null) await dropSession();
    return claims === null ? null : { id: claims.sub, email: claims.email };
  });

/** What the sign-in forms need: the Turnstile site key and which OAuth sign-ins are enabled. */
export const getAuthOptions = createServerFn({ method: 'GET' })
  .middleware([serverErrors])
  .handler(async () => ({ turnstileSiteKey: turnstileSiteKey(), ...(await gotrue.oauthProviders()) }));

export const signUp = createServerFn({ method: 'POST' })
  .validator(credentials)
  .handler(({ data }) =>
    guarded(
      'signUp',
      async () => signUpOutcome(await gotrue.signUp(data.email, data.password, data.captchaToken, getLocale())),
      fail('unavailable'),
    ),
  );

export const signIn = createServerFn({ method: 'POST' })
  .validator(credentials)
  .handler(({ data }) =>
    guarded(
      'signIn',
      async (): Promise<AuthOutcome> => {
        const result = await gotrue.signInWithPassword(data.email, data.password, data.captchaToken);
        if (!result.ok) return signInOutcome(result);
        return (await keepLogin(result.value)) ? ok : fail('unavailable');
      },
      fail('unavailable'),
    ),
  );

export const sendMagicLink = createServerFn({ method: 'POST' })
  .validator(credentials.pick({ email: true, captchaToken: true }))
  .handler(({ data }) =>
    guarded(
      'sendMagicLink',
      async () => emailFlowOutcome(await gotrue.sendMagicLink(data.email, data.captchaToken)),
      fail('unavailable'),
    ),
  );

/** `email_mismatch`: the link belongs to another address than the one the user typed. */
export type ConfirmOutcome = AuthOutcome | { ok: false; error: 'email_mismatch' };

/**
 * Redeems a confirmation or magic-link mail. A POST from the confirm page, so link scanners can't spend it. The user
 * types the address the mail went to, and the session is kept only if the link belongs to it: holding someone else's
 * link (a forwarded mail, an attacker's own link) can't switch this browser to that account.
 */
export const confirmEmail = createServerFn({ method: 'POST' })
  .validator(z.object({ tokenHash: z.string().min(1).max(256), email: z.email().max(254) }))
  .handler(({ data }) =>
    guarded(
      'confirmEmail',
      async (): Promise<ConfirmOutcome> => {
        const result = await gotrue.verifyEmailLink(data.tokenHash);
        if (!result.ok) return linkOutcome(result);
        const { session, email } = result.value;
        if (email.toLowerCase() !== data.email.toLowerCase()) {
          // The link is spent either way; the session it created is ended rather than left unused. The browser keeps
          // its current login whatever Auth answers.
          await gotrue.endUnusedSession(session, 'mismatched');
          return { ok: false, error: 'email_mismatch' };
        }
        return (await keepLogin(session)) ? ok : fail('unavailable');
      },
      fail('unavailable'),
    ),
  );

/** Starts Google or Apple sign-in; the browser goes to the returned Auth URL, and `/auth/callback` finishes it. */
export const startOAuthSignIn = createServerFn({ method: 'POST' })
  .middleware([serverErrors])
  .validator(z.object({ provider: z.enum(['google', 'apple']), redirect: z.string().max(2048) }))
  .handler(({ data }) => ({ url: beginOAuth(data.provider, data.redirect) }));

/** Ends the session through our API (`POST /v1/me/sign-out`). Never throws: false if the API didn't confirm it. */
async function endSessionAtApi(accessToken: string): Promise<boolean> {
  try {
    const res = await signOutSession(api(accessToken));
    if (res.status === 204) return true;
    console.error('POST /v1/me/sign-out failed', res.status);
  } catch (error) {
    console.error('POST /v1/me/sign-out failed', error);
  }
  return false;
}

/**
 * Signs out locally even when Auth can't confirm revocation. In that case the server-side session may remain
 * active beyond the expiry of its current access token.
 */
export const signOut = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .handler(async ({ context }): Promise<{ ok: true; revoked: boolean }> => {
    // Already signed out (a retry whose first answer got lost): report what that sign-out recorded.
    if (!(await hasLogin())) return { ok: true, revoked: !(await endedLocally()) };
    let revoked = false;
    if (context.session !== null) {
      // Our API first: it refuses the session at once (its Auth check is cached) and then ends it at Auth itself, so
      // the Auth logout below may find the session gone already.
      const ended = await endSessionAtApi(context.session.accessToken);
      try {
        const result = await gotrue.signOut(context.session.accessToken);
        revoked = result.ok || ended;
        if (!result.ok && !ended) console.error('Auth logout failed', result.status, result.code);
      } catch (error) {
        revoked = ended;
        if (!ended) console.error('Auth logout failed', error);
      }
    } else console.error('Auth logout skipped: the session could not be refreshed');
    await endSession(revoked);
    return { ok: true, revoked };
  });
