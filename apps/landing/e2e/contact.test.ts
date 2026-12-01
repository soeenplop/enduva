// End-to-end checks of the contact form (#281) against the static build (dist/client), with Turnstile and the API
// intercepted in Playwright so the tests never hit external hosts.
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactEndpoint } from '../site.mjs';

const root = new URL('../dist/client/', import.meta.url).pathname;
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  const file = normalize(join(root, path.endsWith('/') ? `${path}index.html` : path));
  if (!file.startsWith(root)) return void res.writeHead(403).end();
  readFile(file).then(
    (body) => res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body),
    () => res.writeHead(404).end(),
  );
});

const TURNSTILE_SCRIPT_GLOB = 'https://challenges.cloudflare.com/turnstile/v0/api.js*';
const TURNSTILE_STUB = `
  window.__turnstileResets = 0;
  window.__turnstileTokens = 0;
  window.__turnstileAction = null;
  window.turnstile = {
    render(el, opts) {
      el.dataset.turnstileSize = opts.size;
      window.__turnstileAction = opts.action ?? null;
      el.textContent = 'turnstile-stub';
      window.__turnstileCallback = (token) => {
        opts.callback(token);
        window.__turnstileTokens += 1;
      };
      setTimeout(() => window.__turnstileCallback('stub-turnstile-token'), 0);
      return 'widget-1';
    },
    reset() {
      window.__turnstileResets += 1;
      setTimeout(() => window.__turnstileCallback?.('stub-turnstile-token-next'), 0);
    },
    remove() {},
  };
`;

let origin = '';
let browser: Browser;

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server.close();
});

async function stubTurnstile(page: Page) {
  await page.route(TURNSTILE_SCRIPT_GLOB, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: TURNSTILE_STUB }),
  );
}

async function waitForTokens(page: Page, count: number) {
  await page.waitForFunction(
    (wanted) => (window as unknown as { __turnstileTokens?: number }).__turnstileTokens === wanted,
    count,
  );
}

describe('contact form', () => {
  it.each([
    ['de', '/de/imprint/', '/de/contact/', 'Kontaktformular', '/de/privacy/'],
    ['en', '/en/imprint/', '/en/contact/', 'Contact form', '/en/privacy/'],
  ])(
    'links from %s imprint to the contact page and privacy policy',
    async (_locale, imprintPath, contactPath, linkText, privacyPath) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      await stubTurnstile(page);

      await page.goto(origin + imprintPath);
      const link = page.getByRole('link', { name: linkText });
      expect(await link.getAttribute('href')).toBe(contactPath);
      await link.click();
      await page.waitForURL(`${origin}${contactPath}`);

      const privacyLink = page.locator(`.contact-privacy a[href="${privacyPath}"]`);
      expect(await privacyLink.count()).toBe(1);
      await context.close();
    },
  );

  it('submits a valid message, announces success and resets the form and Turnstile', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await stubTurnstile(page);

    const posted: unknown[] = [];
    await page.route(contactEndpoint, async (route) => {
      posted.push(route.request().postDataJSON());
      await route.fulfill({ status: 204 });
    });

    await page.goto(`${origin}/en/contact/`);
    await waitForTokens(page, 1);
    expect(
      await page.evaluate(() => (window as unknown as { __turnstileAction: string | null }).__turnstileAction),
    ).toBe('contact');
    // Live region is mounted and exposed before status text changes (not display:none).
    const statusRegion = page.getByRole('status');
    expect(await statusRegion.count()).toBe(1);
    expect(await statusRegion.evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
    await page.getByLabel('Name (optional)', { exact: true }).fill('  Erika  ');
    await page.getByLabel('Email address', { exact: true }).fill('erika@example.org');
    await page.getByLabel('Message', { exact: true }).fill('Hello Enduva team');
    await page.getByRole('button', { name: 'Send message' }).click();

    await page.waitForFunction(() =>
      document.querySelector('[role="status"]')?.textContent?.includes('your message has arrived'),
    );
    expect(await statusRegion.textContent()).toContain('your message has arrived');
    expect(posted).toEqual([
      {
        name: 'Erika',
        email: 'erika@example.org',
        message: 'Hello Enduva team',
        turnstileToken: 'stub-turnstile-token',
      },
    ]);
    expect(await page.getByLabel('Email address', { exact: true }).inputValue()).toBe('');
    expect(await page.getByLabel('Message', { exact: true }).inputValue()).toBe('');
    expect(await page.evaluate(() => (window as unknown as { __turnstileResets: number }).__turnstileResets)).toBe(1);
    await context.close();
  });

  it('rejects invalid entries client-side and surfaces API errors without clearing the message', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await stubTurnstile(page);

    const calls: number[] = [];
    let nextResponse: { status: number; body: Record<string, unknown> } = {
      status: 400,
      body: { code: 'captcha_failed' },
    };
    await page.route(contactEndpoint, async (route) => {
      calls.push(1);
      await route.fulfill({
        status: nextResponse.status,
        contentType: 'application/problem+json',
        body: JSON.stringify(nextResponse.body),
      });
    });

    await page.goto(`${origin}/de/contact/`);
    await waitForTokens(page, 1);
    await page.getByLabel('E-Mail-Adresse', { exact: true }).fill('not-an-email');
    await page.getByLabel('Nachricht', { exact: true }).fill('Hallo');
    await page.getByRole('button', { name: 'Nachricht senden' }).click();
    expect(await page.getByRole('alert').textContent()).toContain('E-Mail-Adresse');
    expect(calls).toHaveLength(0);

    await page.getByLabel('E-Mail-Adresse', { exact: true }).fill('erika@example.org');
    await page.getByRole('button', { name: 'Nachricht senden' }).click();
    await page.waitForFunction(() => document.querySelector('[role="alert"]')?.textContent?.includes('Spam-Prüfung'));
    expect(calls).toHaveLength(1);
    expect(await page.getByLabel('Nachricht', { exact: true }).inputValue()).toBe('Hallo');
    await waitForTokens(page, 2);

    nextResponse = { status: 429, body: { code: 'rate_limited' } };
    await page.getByRole('button', { name: 'Nachricht senden' }).click();
    await page.waitForFunction(() =>
      document.querySelector('[role="alert"]')?.textContent?.includes('mehrere Nachrichten'),
    );
    await waitForTokens(page, 3);

    nextResponse = { status: 503, body: { code: 'contact_unavailable' } };
    await page.getByRole('button', { name: 'Nachricht senden' }).click();
    await page.waitForFunction(() =>
      document.querySelector('[role="alert"]')?.textContent?.includes('hello@binda.one'),
    );
    await context.close();
  });

  it('fits within 320 CSS px even when Turnstile fails to load', async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    await page.route(TURNSTILE_SCRIPT_GLOB, (route) => route.abort());

    await page.goto(`${origin}/de/contact/`);
    await page.getByRole('alert').waitFor();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(320);
    await context.close();
  });
});
