// Server-side Turnstile rejection (#145): the production web build in Chromium against a local Supabase Auth (GoTrue)
// stack configured with Cloudflare's documented always-fail test secret (2x0000000000000000000000000000000AA), while
// the page renders Cloudflare's always-passing test widget (1x00000000000000000000AA) so forms submit a non-empty
// token. Run via `pnpm --filter @enduva/web test:e2e:captcha-fail` (scripts/e2e-captcha-fail.mjs).
import { randomUUID } from 'node:crypto';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localStack } from './local-stack';
import { startPreviewOnFreePort } from './preview';

const stack = localStack();
if (stack === undefined) {
  throw new Error(
    'captcha-rejection.test.ts requires a running local Supabase stack with Turnstile always-fail secret (run `pnpm --filter @enduva/web test:e2e:captcha-fail`)',
  );
}

const SESSION_COOKIE_PATTERN = /^(?:__Host-)?enduva-(?:session-[ab]|(?:refresh|ended)-[A-Za-z0-9_-]{16}|login)$/;

let origin = '';
let stopPreview = () => {};
let browser: Browser;

beforeAll(async () => {
  const preview = await startPreviewOnFreePort((webOrigin) => ({
    // Port 9 (discard) refuses connections: rejected sign-ins never reach the API, and if Auth mistakenly accepted the
    // token, startLogin() would still write the session cookies before the best-effort locale read.
    ENDUVA_API_URL: 'http://127.0.0.1:9',
    ENDUVA_AUTH_URL: stack.authUrl,
    ENDUVA_AUTH_PUBLISHABLE_KEY: stack.publishableKey,
    ENDUVA_WEB_ORIGIN: webOrigin,
    // Cloudflare's always-passing widget site key produces a non-empty token (`XXXX.DUMMY.TOKEN.XXXX`) in the browser,
    // which GoTrue then rejects server-side with Cloudflare's always-fail secret.
    ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
  }));
  origin = preview.origin;
  stopPreview = preview.stop;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  stopPreview();
});

/** Creates a confirmed synthetic user via Auth's Admin API (which bypasses captcha), returning valid credentials. */
async function createConfirmedUser() {
  const email = `e2e-captcha-${randomUUID()}@example.com`;
  const password = `pw-${randomUUID()}`;
  const res = await fetch(`${stack!.authUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: stack!.secretKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  expect(res.status).toBe(200);
  return { email, password };
}

/** A page whose uncaught errors fail the test. */
async function open() {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

/** Waits for the Turnstile widget to produce a token (enabling the submit button) and clicks it. */
async function submit(page: Page, name: string) {
  const button = page.getByRole('button', { name, exact: true });
  await expect.poll(() => button.isEnabled(), { timeout: 20_000 }).toBe(true);
  await button.click();
}

/** All session and login cookies set in the browser context (excluding `enduva-locale`). */
async function authCookies(page: Page) {
  const cookies = await page.context().cookies();
  return cookies.filter(
    (cookie) =>
      SESSION_COOKIE_PATTERN.test(cookie.name) ||
      (/^(?:__Host-)?enduva-/.test(cookie.name) && cookie.name !== 'enduva-locale'),
  );
}

/** Number of mails delivered to `to` in Mailpit. */
async function mailCount(to: string): Promise<number> {
  const search = `${stack!.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`;
  const body = (await (await fetch(search)).json()) as { messages?: unknown[] };
  return body.messages?.length ?? 0;
}

describe('server-side Turnstile captcha rejection (always-fail secret)', () => {
  it('rejects valid credentials with the dummy token at GoTrue', async () => {
    const { email, password } = await createConfirmedUser();
    const res = await fetch(`${stack.authUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: stack.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        // Cloudflare's dummy token: the always-pass test secret would accept it, the always-fail one must not.
        gotrue_meta_security: { captcha_token: 'XXXX.DUMMY.TOKEN.XXXX' },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error_code?: string;
      access_token?: unknown;
      refresh_token?: unknown;
    };
    expect(body.error_code).toBe('captcha_failed');
    expect(body.access_token).toBeUndefined();
    expect(body.refresh_token).toBeUndefined();
  });

  it('rejects valid credentials with a non-empty token on sign-in and issues no session cookie', async () => {
    const { email, password } = await createConfirmedUser();
    const { page, errors, close } = await open();
    const serverFnPosts: { body: string; setCookies: string[] }[] = [];
    page.on('response', (res) => {
      const req = res.request();
      if (req.url().includes('/_serverFn/') && req.method() === 'POST') {
        void res.headerValues('set-cookie').then((setCookies) => {
          serverFnPosts.push({ body: req.postData() ?? '', setCookies });
        });
      }
    });

    try {
      await page.goto(`${origin}/sign-in`);
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(password);
      await submit(page, 'Sign in');

      await page.getByRole('alert').filter({ hasText: 'The security check failed. Please try again.' }).waitFor();
      await expect.poll(() => serverFnPosts.length).toBe(1);
      expect(page.url()).toBe(`${origin}/sign-in`);
      expect(serverFnPosts[0]?.body).toContain('XXXX.DUMMY.TOKEN.XXXX');
      expect(serverFnPosts[0]?.setCookies).toEqual([]);
      expect(await authCookies(page)).toEqual([]);

      // Magic-link sign-in for the same confirmed account is rejected too, without mailing a link or setting cookies.
      await submit(page, 'Email me a sign-in link instead');
      await expect.poll(() => serverFnPosts.length).toBe(2);
      await page.getByRole('alert').filter({ hasText: 'The security check failed. Please try again.' }).waitFor();
      expect(await page.getByRole('status').count()).toBe(0);
      expect(serverFnPosts[1]?.body).toContain('XXXX.DUMMY.TOKEN.XXXX');
      expect(serverFnPosts[1]?.setCookies).toEqual([]);
      expect(await authCookies(page)).toEqual([]);
      expect(await mailCount(email)).toBe(0);

      // Visiting a protected route still redirects unauthenticated to sign-in.
      await page.goto(`${origin}/profile`);
      await page.waitForURL(`${origin}/sign-in?redirect=%2Fprofile`);
      expect(await authCookies(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('rejects sign-up with a non-empty token, sends no confirmation mail and issues no session cookie', async () => {
    const { page, errors, close } = await open();
    const email = `e2e-signup-${randomUUID()}@example.com`;
    const password = `pw-${randomUUID()}`;
    const serverFnPosts: { setCookies: string[] }[] = [];
    page.on('response', (res) => {
      const req = res.request();
      if (req.url().includes('/_serverFn/') && req.method() === 'POST') {
        void res.headerValues('set-cookie').then((setCookies) => {
          serverFnPosts.push({ setCookies });
        });
      }
    });

    try {
      await page.goto(`${origin}/sign-up`);
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(password);
      await submit(page, 'Create account');

      await page.getByRole('alert').filter({ hasText: 'The security check failed. Please try again.' }).waitFor();
      await expect.poll(() => serverFnPosts.length).toBe(1);
      expect(page.url()).toBe(`${origin}/sign-up`);
      expect(await page.getByRole('heading', { name: 'Email confirmation pending' }).count()).toBe(0);
      expect(serverFnPosts[0]?.setCookies).toEqual([]);
      expect(await authCookies(page)).toEqual([]);
      expect(await mailCount(email)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
});
