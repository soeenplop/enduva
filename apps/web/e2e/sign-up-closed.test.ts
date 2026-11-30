// The G1.0 sign-up lock in the browser: the production build against a stub of Auth that answers every sign-up with
// `signup_disabled`, as production does until G1. Needs no local Supabase stack, so it runs wherever Chromium does.
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort } from './local-stack';
import { startPreview } from './preview';

let auth: Server;
let origin = '';
let stopPreview = () => {};
let browser: Browser;
let signUps = 0;

beforeAll(async () => {
  auth = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url?.startsWith('/auth/v1/settings'))
      return res.end(JSON.stringify({ disable_signup: true, external: {} }));
    if (req.method === 'POST' && req.url?.startsWith('/auth/v1/signup')) {
      signUps += 1;
      res.statusCode = 422;
      return res.end(
        JSON.stringify({ code: 422, error_code: 'signup_disabled', msg: 'Signups not allowed for this instance' }),
      );
    }
    res.statusCode = 404;
    res.end('{}');
  }).listen(0, '127.0.0.1');
  await once(auth, 'listening');
  const port = await freePort();
  const preview = await startPreview(
    {
      ENDUVA_AUTH_URL: `http://127.0.0.1:${(auth.address() as AddressInfo).port}`,
      ENDUVA_AUTH_PUBLISHABLE_KEY: 'stub',
      ENDUVA_WEB_ORIGIN: `http://127.0.0.1:${port}`,
      // Cloudflare's always-passing test site key.
      ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    },
    port,
  );
  origin = preview.origin;
  stopPreview = preview.stop;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  stopPreview();
  auth?.close();
});

describe('sign-up lock', () => {
  it('shows the "sign-up closed" card when Auth refuses sign-up with signup_disabled', async () => {
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(`${origin}/sign-up`);
      await page.getByLabel('Email').fill('someone@example.com');
      await page.getByLabel('Password').fill('a-long-password');
      const submit = page.getByRole('button', { name: 'Create account', exact: true });
      await expect.poll(() => submit.isEnabled(), { timeout: 20_000 }).toBe(true);
      await submit.click();

      const heading = page.getByRole('heading', { level: 1, name: "Sign-up isn't open yet" });
      await heading.waitFor();
      await page.getByRole('status').filter({ hasText: 'If you already have an account, you can sign in' }).waitFor();
      expect(signUps).toBe(1);
      // The form is gone, focus is on the result, and the way on is sign-in.
      expect(await page.getByRole('button', { name: 'Create account', exact: true }).count()).toBe(0);
      expect(await heading.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await page.getByRole('main').getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe(
        '/sign-in',
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
