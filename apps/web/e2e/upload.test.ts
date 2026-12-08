// File upload (task 1.4b) end to end: the production build in Chromium, the built API, the built worker and the
// local Supabase stack with Storage. Uploads real FIT fixtures through the UI, verifies progress/parse status
// transitions, cancellation, cache invalidation, duplicate detection, error handling, consent gating and the
// resulting activity in `/endurance`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { consentVersions } from '@enduva/contracts';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localStack, newSession, startApi, startWorker } from './local-stack';
import { startPreviewOnFreePort } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

const fixturePath = (name: string) =>
  fileURLToPath(new URL(`../../api/test/fixtures/activity-import/${name}`, import.meta.url));

type User = Awaited<ReturnType<typeof newSession>>;

let origin = '';
let apiUrl = '';
const stops: (() => unknown)[] = [];
let browser: Browser;

beforeAll(async () => {
  if (stack === undefined) return;
  const api = await startApi(stack);
  apiUrl = api.url;
  stops.push(api.stop);
  const worker = await startWorker(stack);
  stops.push(worker.stop);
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
  // The worker's stop waits for its exit (local-stack.ts).
  await Promise.all(stops.map((stop) => stop()));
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
  it('uploads a FIT file, invalidates the /endurance cache on client nav and persists history across reloads', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);

    // Visit /endurance first so the client activities cache is populated with the empty list.
    await page.goto(`${origin}/endurance`);
    await page.getByRole('heading', { name: 'No endurance activities yet' }).waitFor();
    await page.getByRole('link', { name: 'Upload FIT / GPX / TCX' }).first().click();
    await page.waitForURL(`${origin}/endurance/upload`);
    await page.getByRole('heading', { level: 1, name: 'Import workout file' }).waitFor();
    expect(await page.getByRole('link', { name: 'Endurance', exact: true }).getAttribute('aria-current')).toBe('page');

    // Wait for consents to load so the upload control is enabled.
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);
    await fileInput(page).setInputFiles(fixturePath('garmin-forerunner-run.fit'));

    // Worker parses the uploaded FIT file and the UI transitions to Import complete via per-ID polling.
    await page.getByRole('heading', { name: 'Import complete' }).waitFor({ timeout: 30_000 });
    expect(await page.textContent('main')).toContain('garmin-forerunner-run.fit');

    // Client-side navigation back to /endurance (no reload): the invalidated cache shows the new activity at once.
    await page.getByRole('link', { name: 'View in Endurance' }).first().click();
    await page.waitForURL(`${origin}/endurance`);
    await activities(page).first().waitFor();
    expect(await activities(page).count()).toBe(1);
    const rowText = await activities(page).first().textContent();
    expect(rowText).toContain('Garmin Forerunner');
    expect(rowText).toContain('5.0 km');

    // Separately revisit /endurance/upload and perform a full reload to verify history persistence.
    await page.getByRole('link', { name: 'Upload FIT / GPX / TCX' }).first().click();
    await page.waitForURL(`${origin}/endurance/upload`);
    await page.reload();
    const history = page.getByRole('region', { name: 'Recent imports' });
    await history.getByText('Imported').waitFor();
    expect(await history.textContent()).toContain('FIT');

    expect(errors).toEqual([]);
    await close();
  });

  it('cancels an in-flight upload on the server and records it as Cancelled in history', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance/upload`);
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);

    // Hold the signed Storage PUT open until the user clicks Cancel upload.
    let releasePut!: () => void;
    const putHeld = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    await page.route('**/storage/v1/object/upload/sign/**', async (route) => {
      await putHeld;
      await route.abort('aborted').catch(() => undefined);
    });

    await fileInput(page).setInputFiles(fixturePath('wahoo-elemnt-ride.fit'));
    await page.getByRole('button', { name: 'Cancel upload' }).waitFor();

    // Fail the first server cancel attempt: UI must not claim "Upload cancelled" until the server confirms it.
    let failNextCancel = true;
    await page.route('**/_serverFn/**', async (route) => {
      if (failNextCancel && route.request().method() === 'POST') {
        failNextCancel = false;
        await route.fulfill({ status: 500, body: 'unavailable' });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Cancel upload' }).click();
    releasePut();

    const cancelAlert = page.getByRole('alert').filter({ hasText: 'Cancellation not confirmed' });
    await cancelAlert.waitFor({ timeout: 10_000 });
    await page.unroute('**/_serverFn/**');

    // Retrying cancellation for the same import ID confirms it on the server and clears the open slot.
    await cancelAlert.getByRole('button', { name: 'Retry cancellation' }).click();
    await page.getByRole('heading', { name: 'Upload cancelled' }).waitFor();
    const history = page.getByRole('region', { name: 'Recent imports' });
    await history.getByText('Cancelled').waitFor();
    expect(await history.textContent()).not.toContain('Awaiting upload');

    // Reload to verify the server row itself is cancelled (no leaked awaiting_upload slot).
    await page.reload();
    await page.getByRole('region', { name: 'Recent imports' }).getByText('Cancelled').waitFor();
    expect(await page.getByRole('region', { name: 'Recent imports' }).textContent()).not.toContain('Awaiting upload');

    expect(errors).toEqual([]);
    await close();
  });

  it('keeps a cancel during a pending create in a cancelling state until the server confirms it', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance/upload`);
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);

    // Hold the create server function (the first POST after choosing a file) until the user has cancelled, and the
    // cancel server function (the first POST naming the import) until the panel has been checked after create.
    let releaseCreate!: () => void;
    const createHeld = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let releaseCancel!: () => void;
    const cancelHeld = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    let cancelArrived!: () => void;
    const cancelSent = new Promise<void>((resolve) => {
      cancelArrived = resolve;
    });
    let createSeen = false;
    let cancelSeen = false;
    await page.route('**/_serverFn/**', async (route) => {
      if (route.request().method() === 'POST') {
        if (!createSeen) {
          createSeen = true;
          await createHeld;
        } else if (!cancelSeen && (route.request().postData() ?? '').includes('importId')) {
          cancelSeen = true;
          cancelArrived();
          await cancelHeld;
        }
      }
      await route.continue();
    });

    await fileInput(page).setInputFiles(fixturePath('wahoo-elemnt-ride.fit'));
    await page.getByRole('button', { name: 'Cancel upload' }).click();

    // The outcome is unknown while create is pending: no success and no way to leave this upload yet.
    await page.getByRole('status').filter({ hasText: 'Cancelling…' }).waitFor();
    expect(await page.getByRole('heading', { name: 'Upload cancelled' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Choose another file' }).count()).toBe(0);

    // Create has resolved and the cancel is on its way: still cancelling until the server confirms it.
    releaseCreate();
    await cancelSent;
    expect(await page.getByRole('status').filter({ hasText: 'Cancelling…' }).count()).toBe(1);
    expect(await page.getByRole('heading', { name: 'Upload cancelled' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Choose another file' }).count()).toBe(0);

    releaseCancel();
    await page.getByRole('heading', { name: 'Upload cancelled' }).waitFor({ timeout: 10_000 });
    await page.unroute('**/_serverFn/**');
    await page.reload();
    const history = page.getByRole('region', { name: 'Recent imports' });
    await history.getByText('Cancelled').waitFor();
    expect(await history.textContent()).not.toContain('Awaiting upload');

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

  it('keeps upload controls disabled on consent fetch or refetch error and recovers on retry', async () => {
    const user = await newUser();
    const { page, errors, close } = await open(user);

    // Populate the shared consent query cache with a granted consent on /endurance first.
    await page.goto(`${origin}/endurance`);
    await page.getByRole('heading', { name: 'No endurance activities yet' }).waitFor();

    // Now fail client-side server-function reads when navigating to /endurance/upload: the refetch error must
    // disable uploads and show the retry alert despite the cached grant.
    await page.route('**/_serverFn/**', (route) => route.fulfill({ status: 500, body: 'unavailable' }));
    await page.getByRole('link', { name: 'Upload FIT / GPX / TCX' }).first().click();
    await page.waitForURL(`${origin}/endurance/upload`);

    const consentAlert = page
      .getByRole('alert')
      .filter({ hasText: "Your privacy consent settings couldn't be loaded." });
    await consentAlert.waitFor({ timeout: 15_000 });
    expect(await fileInput(page).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Choose file' }).isDisabled()).toBe(true);

    // Restore server functions and click Retry: consent loads and upload controls enable.
    await page.unroute('**/_serverFn/**');
    await consentAlert.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => fileInput(page).isDisabled()).toBe(false);
    expect(await consentAlert.count()).toBe(0);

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
