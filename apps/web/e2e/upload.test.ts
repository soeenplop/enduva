// File upload (task 1.4b) end to end: the production build in Chromium, the built API, the built worker and the
// local Supabase stack with Storage. Uploads real FIT fixtures through the UI, verifies progress/parse status
// transitions, duplicate detection, error handling, consent gating and the resulting activity in `/endurance`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { consentVersions } from '@enduva/contracts';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, localStack, newSession, startApi, startWorker } from './local-stack';
import { startPreview } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

const fixturePath = (name: string) =>
  fileURLToPath(new URL(`../../api/test/fixtures/activity-import/${name}`, import.meta.url));

type User = Awaited<ReturnType<typeof newSession>>;

let origin = '';
let apiUrl = '';
const stops: (() => void)[] = [];
let browser: Browser;

beforeAll(async () => {
  if (stack === undefined) return;
  const api = await startApi(stack);
  apiUrl = api.url;
  stops.push(api.stop);
  const worker = await startWorker(stack);
  stops.push(worker.stop);
  const port = await freePort();
  const preview = await startPreview(
    {
      ENDUVA_API_URL: api.url,
      ENDUVA_AUTH_URL: stack.authUrl,
      ENDUVA_AUTH_PUBLISHABLE_KEY: stack.publishableKey,
      ENDUVA_WEB_ORIGIN: `http://127.0.0.1:${port}`,
      ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    },
    port,
  );
  origin = preview.origin;
  stops.push(preview.stop);
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  for (const stop of stops) stop();
});

async function newUser({ consent = true } = {}) {
  const user = await newSession(stack!);
  if (consent) {
    const res = await fetch(`${apiUrl}/v1/me/consents/health_data`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ granted: true, consentVersion: consentVersions.health_data, source: 'web' }),
    });
    expect(res.status).toBe(200);
  }
  return user;
}

async function open(user: User, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ locale: 'en-US', viewport });
  const tokens = Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString(
    'base64url',
  );
  await context.addCookies([
    { name: 'enduva-login', value: 'a.E2Eupload0000000', url: origin },
    { name: 'enduva-session-a', value: `E2Eupload0000000.${tokens}`, url: origin },
  ]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

const fileInput = (page: Page) => page.getByLabel('Choose a FIT, GPX or TCX file');
const activities = (page: Page) => page.getByRole('region', { name: 'Activities' }).getByRole('article');

describe.skipIf(stack === undefined)(`file upload (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('uploads a FIT file, polls parse completion, persists history and shows the activity in /endurance', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);

    // Start from /endurance and follow the upload action link.
    await page.goto(`${origin}/endurance`);
    await page.getByRole('heading', { level: 1, name: 'Endurance & activities' }).waitFor();
    await page.getByRole('link', { name: 'Upload FIT / GPX / TCX' }).first().click();
    await page.waitForURL(`${origin}/endurance/upload`);
    await page.getByRole('heading', { level: 1, name: 'Import workout file' }).waitFor();
    expect(await page.getByRole('link', { name: 'Endurance', exact: true }).getAttribute('aria-current')).toBe('page');

    // Wait for consents to load so the upload control is enabled.
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);
    await fileInput(page).setInputFiles(fixturePath('garmin-forerunner-run.fit'));

    // Worker parses the uploaded FIT file and the UI transitions to Import complete.
    await page.getByRole('heading', { name: 'Import complete' }).waitFor({ timeout: 30_000 });
    expect(await page.textContent('main')).toContain('garmin-forerunner-run.fit');

    // Recent imports reflects the finished FIT import and survives a full reload.
    const history = page.getByRole('region', { name: 'Recent imports' });
    await history.getByText('Imported').waitFor();
    await page.reload();
    await page.getByRole('region', { name: 'Recent imports' }).getByText('Imported').waitFor();
    expect(await page.getByRole('region', { name: 'Recent imports' }).textContent()).toContain('FIT');

    // Navigate back to /endurance: the parsed activity is listed.
    await page.getByRole('link', { name: 'Back to Endurance' }).click();
    await page.waitForURL(`${origin}/endurance`);
    await activities(page).first().waitFor();
    expect(await activities(page).count()).toBe(1);
    const rowText = await activities(page).first().textContent();
    expect(rowText).toContain('Garmin Forerunner');
    expect(rowText).toContain('5.0 km');

    expect(errors).toEqual([]);
    await close();
  });

  it('detects duplicate files, validates extensions client-side and reports corrupt files', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance/upload`);
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);

    // Client-side validation rejects unsupported extensions immediately.
    await fileInput(page).setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not a workout'),
    });
    await page.getByRole('alert').getByText('Only FIT, GPX and TCX files are supported.').waitFor();
    await page.getByRole('button', { name: 'Choose another file' }).click();

    // First valid upload succeeds.
    await fileInput(page).setInputFiles(fixturePath('coros-pace-trail-run.fit'));
    await page.getByRole('heading', { name: 'Import complete' }).waitFor({ timeout: 30_000 });

    // Re-uploading the same file reports a duplicate without erroring.
    await page.getByRole('button', { name: 'Upload another file' }).click();
    await fileInput(page).setInputFiles(fixturePath('coros-pace-trail-run.fit'));
    await page.getByRole('heading', { name: 'Already imported' }).waitFor({ timeout: 30_000 });
    await page.getByRole('region', { name: 'Recent imports' }).getByText('Duplicate').waitFor();

    // Corrupt FIT bytes fail during worker parsing with a localized error message.
    await page.getByRole('button', { name: 'Upload another file' }).click();
    const corrupt = Buffer.from(readFileSync(fixturePath('garmin-forerunner-run.fit')));
    corrupt[600] = (corrupt[600] ?? 0) ^ 0xff;
    await fileInput(page).setInputFiles({
      name: 'corrupt.fit',
      mimeType: 'application/octet-stream',
      buffer: corrupt,
    });
    await page.getByRole('alert').getByRole('heading', { name: 'Import failed' }).waitFor({ timeout: 30_000 });
    expect(await page.getByRole('alert').textContent()).toContain("This file couldn't be read.");
    await page.getByRole('region', { name: 'Recent imports' }).getByText('Failed').waitFor();

    expect(errors).toEqual([]);
    await close();
  });

  it('blocks uploads without health-data consent and reflows at 320 px', async () => {
    const user = await newUser({ consent: false });
    const { page, errors, close } = await open(user, { width: 320, height: 640 });
    await page.goto(`${origin}/endurance/upload`);
    await page.getByRole('status').filter({ hasText: 'Importing workout files stores health data' }).waitFor();
    expect(await page.getByRole('link', { name: 'Manage consent' }).getAttribute('href')).toBe(
      '/profile#consent-title',
    );
    expect(await fileInput(page).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Choose file' }).isDisabled()).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    expect(errors).toEqual([]);
    await close();
  });

  it('sends a signed-out visitor to sign-in', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${origin}/endurance/upload`);
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fendurance%2Fupload`);
    await context.close();
  });
});
