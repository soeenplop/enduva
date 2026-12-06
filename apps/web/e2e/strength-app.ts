// Shared setup of the strength pages' browser tests (task 2.4): the production build against the built API and the
// local Supabase stack, with fresh synthetic users. Locally the suites are skipped without a stack.
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect } from 'vitest';
import { localStack, newSession, startApi } from './local-stack';
import { startPreviewOnFreePort } from './preview';

export const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

export type User = Awaited<ReturnType<typeof newSession>>;

/**
 * Starts the API (with `apiEnv` on top of the test environment), the web preview and Chromium for the calling test
 * file; `open` gives a signed-in page.
 */
export function strengthApp(apiEnv: Record<string, string> = {}) {
  let origin = '';
  let apiUrl = '';
  const stops: (() => void)[] = [];
  let browser: Browser;

  beforeAll(async () => {
    if (stack === undefined) return;
    const api = await startApi(stack, apiEnv);
    apiUrl = api.url;
    stops.push(api.stop);
    const preview = await startPreviewOnFreePort((webOrigin) => ({
      ENDUVA_API_URL: api.url,
      ENDUVA_AUTH_URL: stack.authUrl,
      ENDUVA_AUTH_PUBLISHABLE_KEY: stack.publishableKey,
      ENDUVA_WEB_ORIGIN: webOrigin,
      ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    }));
    origin = preview.origin;
    stops.push(preview.stop);
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    for (const stop of stops) stop();
  });

  return {
    origin: () => origin,
    apiUrl: () => apiUrl,
    newUser: () => newSession(stack!),
    /** An API call as `user` that must answer `status`; returns the JSON body (or null for 204). */
    async call(user: User, method: string, path: string, body?: object, status = 200) {
      const res = await fetch(`${apiUrl}/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      expect(res.status, `${method} ${path}`).toBe(status);
      return res.status === 204 ? null : ((await res.json()) as Record<string, unknown>);
    },
    /** A page signed in as `user`, whose uncaught errors are collected. */
    async open(user: User, locale = 'en-US') {
      const context = await browser.newContext({ locale, viewport: { width: 1280, height: 900 } });
      const tokens = Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString(
        'base64url',
      );
      await context.addCookies([
        { name: 'enduva-login', value: 'a.E2Estrength00000', url: origin },
        { name: 'enduva-session-a', value: `E2Estrength00000.${tokens}`, url: origin },
      ]);
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      return { page, errors, close: () => context.close() };
    },
  };
}
