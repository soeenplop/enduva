// The endurance page (task 1.5) end to end: the production build in Chromium, the built API and the local Supabase
// stack. Each test user is fresh and synthetic; its activities are seeded through the sync push, as a device would.
// CI starts the stack (e2e job); locally the suite is skipped without one.
import { randomUUID } from 'node:crypto';
import { consentVersions } from '@enduva/contracts';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localStack, newSession, startApi, startWorker } from './local-stack';
import { startPreviewOnFreePort } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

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

const call = async (user: User, method: string, path: string, body?: object) => {
  const res = await fetch(`${apiUrl}/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  expect(res.status, `${method} ${path}`).toBe(200);
  return res.json() as Promise<Record<string, unknown>>;
};

/** A fresh user with the health-data consent (`consent: false` leaves it off). */
async function newUser({ consent = true } = {}) {
  const user = await newSession(stack!);
  if (consent)
    await call(user, 'PUT', '/me/consents/health_data', {
      granted: true,
      consentVersion: consentVersions.health_data,
      source: 'web',
    });
  return user;
}

interface Seed {
  source?: 'healthkit' | 'fit';
  sport: 'run' | 'ride' | 'hike' | 'swim_pool' | 'swim_open_water';
  startedAt: Date;
  distanceM: number;
  durationS: number;
  elevationGainM?: number;
  title?: string;
}

/** Creates the activities through the sync push, at most 100 per request. */
async function seed(user: User, activities: Seed[]) {
  for (let i = 0; i < activities.length; i += 100) {
    const mutations = activities.slice(i, i + 100).map((a) => ({
      mutationId: randomUUID(),
      entity: 'activity',
      entityId: randomUUID(),
      op: 'upsert',
      payload: {
        sport: a.sport,
        startedAt: a.startedAt.toISOString(),
        timeZone: 'Europe/Berlin',
        durationS: a.durationS,
        distanceM: a.distanceM,
        elevationGainM: a.elevationGainM ?? null,
        avgHeartRate: 150,
        title: a.title ?? null,
        source: a.source ?? 'healthkit',
        externalId: randomUUID().toUpperCase(),
        device: a.source === 'fit' ? 'Garmin Forerunner 965' : 'Apple Watch',
        laps: [],
      },
    }));
    const { results } = (await call(user, 'POST', '/sync/push', { mutations })) as { results: { status: string }[] };
    expect(results.every((r) => r.status === 'applied')).toBe(true);
  }
}

/** A page signed in as `user`, whose uncaught errors fail the test. */
async function open(user: User, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ locale: 'en-US', viewport });
  const tokens = Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString(
    'base64url',
  );
  await context.addCookies([
    { name: 'enduva-login', value: 'a.E2Eendurance0000', url: origin },
    { name: 'enduva-session-a', value: `E2Eendurance0000.${tokens}`, url: origin },
  ]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

const items = (page: Page) => page.getByRole('region', { name: 'Activities' }).getByRole('article');

const DAY = 86_400_000;

describe.skipIf(stack === undefined)(`endurance (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('recommends the FIT recording, allows cancellation and merges the pair after confirmation', async () => {
    const user = await newUser();
    const startedAt = new Date('2026-05-14T05:31:00Z');
    await seed(user, [
      { sport: 'run', startedAt, distanceM: 60000, durationS: 30966 },
      { sport: 'run', startedAt, distanceM: 60000, durationS: 30996, source: 'fit' },
    ]);
    const { page, errors, close } = await open(user, { width: 390, height: 844 });
    try {
      await page.goto(origin + '/endurance');
      await page.getByText('Review possible duplicates', { exact: false }).click();
      const fit = page.getByRole('radio', { name: /Garmin Forerunner 965/ });
      expect(await fit.isChecked()).toBe(true);
      const merge = page.getByRole('button', { name: 'Merge activities' });
      page.once('dialog', (dialog) => void dialog.dismiss());
      await merge.click();
      expect(await fit.isChecked()).toBe(true);
      page.once('dialog', (dialog) => void dialog.accept());
      await merge.click();
      await page.getByText('Activities merged.').waitFor();
      await page.getByText('Review possible duplicates', { exact: false }).waitFor({ state: 'hidden' });
      const result = await call(user, 'GET', '/activities');
      expect(result['items']).toMatchObject([{ source: 'fit', durationS: 30996 }]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('lists, filters, pages and totals the seeded activities', async () => {
    const user = await newUser();
    const now = Date.now();
    // Two activities a minute ago (this week and month in the profile's zone), and 50 old daily runs that only the list shows.
    await seed(user, [
      {
        sport: 'run',
        startedAt: new Date(now - 1000),
        distanceM: 10_000,
        durationS: 3000,
        elevationGainM: 120,
        title: 'Tempo run by the lake',
      },
      {
        sport: 'ride',
        startedAt: new Date(now - 2000),
        distanceM: 40_000,
        durationS: 4800,
        elevationGainM: 300,
        title: 'Fjord ride',
      },
      ...Array.from({ length: 50 }, (_, i): Seed => ({
        sport: 'run',
        startedAt: new Date(now - (60 + i) * DAY),
        distanceM: 5000,
        durationS: 1800,
      })),
    ]);
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance`);
    await page.getByRole('heading', { level: 1, name: 'Endurance & activities' }).waitFor();
    expect(await page.getByRole('link', { name: 'Endurance' }).getAttribute('aria-current')).toBe('page');

    // Newest first, 50 per page.
    await items(page).first().waitFor();
    expect(await items(page).count()).toBe(50);
    expect(await items(page).nth(0).getByRole('heading').textContent()).toBe('Tempo run by the lake');
    expect(await items(page).nth(0).textContent()).toContain('10.0 km');
    expect(await items(page).nth(1).textContent()).toContain('30.0 km/h');
    await page.getByRole('button', { name: 'Load more' }).click();
    await expect.poll(() => items(page).count()).toBe(52);
    expect(await page.getByRole('button', { name: 'Load more' }).count()).toBe(0);

    // This week's totals: the two recent activities only.
    const totals = page.getByRole('region', { name: 'Totals' });
    await expect.poll(() => totals.getAttribute('aria-busy')).toBe('false');
    const text = await totals.textContent();
    expect(text).toContain('50.0 km');
    expect(text).toContain('2 h 10 min');
    expect(text).toContain('420 m');

    // Personal records section: shows records across sports and links to activity detail.
    const records = page.getByRole('region', { name: 'Personal records' });
    await expect.poll(() => records.getAttribute('aria-busy')).toBe('false');
    const recordsText = await records.textContent();
    expect(recordsText).toContain('Longest distance');
    expect(recordsText).toContain('40.0 km');
    expect(recordsText).toContain('10.0 km');
    const runRecordLink = records.getByRole('link', { name: /Longest distance \(Run\)/ });
    expect(await runRecordLink.getAttribute('href')).toMatch(/^\/endurance\/[0-9a-f-]+$/);

    // The sport filter is a link that changes the URL.
    const sportFilters = page.getByRole('list', { name: 'Sport' });
    await sportFilters.getByRole('link', { name: 'Ride' }).click();
    await page.waitForURL(`${origin}/endurance?sport=ride`);
    await expect.poll(() => items(page).count()).toBe(1);
    expect(await sportFilters.getByRole('link', { name: 'Ride' }).getAttribute('aria-current')).toBe('page');
    expect(await sportFilters.getByRole('link', { name: 'All' }).getAttribute('aria-current')).toBeNull();

    // A date range with no rides: the filtered empty state with a reset.
    await page.getByLabel('From', { exact: true }).fill('2020-01-01');
    await page.getByLabel('To', { exact: true }).fill('2020-01-31');
    await page.getByRole('button', { name: 'Apply' }).click();
    await page.getByText('No activities match these filters.').waitFor();
    await page.getByRole('link', { name: 'Reset filters' }).first().click();
    await page.waitForURL(`${origin}/endurance`);
    // The unfiltered list comes back from the cache with both pages it had loaded.
    await expect.poll(() => items(page).count()).toBe(52);
    expect(errors).toEqual([]);
    await close();
  });

  it('charts the training load once the worker has computed it, with its method and estimate labels', async () => {
    const user = await newUser();
    const utcDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
    // The user's own LTHR, resting HR and threshold pace; the maximum heart rate is estimated from the age.
    const me = await fetch(`${apiUrl}/v1/me`, { headers: { authorization: `Bearer ${user.accessToken}` } });
    const patched = await fetch(`${apiUrl}/v1/me`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${user.accessToken}`,
        'content-type': 'application/json',
        'if-match': me.headers.get('etag') ?? '',
      },
      body: JSON.stringify({ birthDate: '1990-05-01' }),
    });
    expect(patched.status).toBe(200);
    await call(user, 'PUT', `/me/thresholds/${utcDay(-60)}`, { lthr: 170, hrRest: 50, thresholdSpeedMps: 3.2 });
    await seed(
      user,
      [20, 10, 3].map((days) => ({
        sport: 'run',
        startedAt: new Date(Date.now() - days * DAY),
        distanceM: 10_000,
        durationS: 3000,
      })),
    );
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance`);
    const load = page.getByRole('region', { name: 'Training load' });
    // No worker yet (no other file's worker runs beside this one): the recompute is queued and nothing is stored.
    await load.getByRole('status').getByText('Recalculating…').waitFor();
    await load.getByText('No training load yet.').waitFor();

    const worker = await startWorker(stack!);
    try {
      await expect
        .poll(
          async () => {
            const view = await call(user, 'GET', `/training-load?from=${utcDay(-30)}&to=${utcDay(1)}`);
            return !view['pending'] && (view['days'] as unknown[]).length > 0;
          },
          { timeout: 45_000, interval: 1000 },
        )
        .toBe(true);
    } finally {
      await worker.stop();
    }
    // The page polls while pending and settles on the chart.
    await load.getByRole('img', { name: /^Fitness, fatigue and form/ }).waitFor({ timeout: 15_000 });
    expect(await load.getByRole('status').count()).toBe(0);
    const text = await load.textContent();
    expect(text).toContain('Fitness (CTL)');
    expect(text).toContain('Weekly load (TRIMP)');
    expect(text).toContain("Load is in TRIMP (Banister's TRIMP^exp)");
    expect(text).toContain('Estimated thresholds (from your age or sessions, not set by you): max heart rate.');
    expect(await load.getByRole('listitem').count()).toBeGreaterThanOrEqual(13);

    const lineChart = load.getByRole('img', { name: /^Fitness, fatigue and form/ });
    const dayPicker = load.getByRole('slider', { name: 'Select day' });
    const recorded = Number(await dayPicker.inputValue());
    const announcement = () => dayPicker.getAttribute('aria-valuetext');
    const todayLabel = await announcement();
    expect(todayLabel).not.toContain('Forecast');
    await dayPicker.press('ArrowRight');
    await expect.poll(announcement).toContain('Forecast');
    await dayPicker.press('ArrowLeft');
    await expect.poll(announcement).toBe(todayLabel);
    await lineChart.press('End');
    await expect.poll(() => dayPicker.inputValue()).toBe(String(recorded + 14));
    await load.locator('[data-chart-tooltip]').waitFor();
    await lineChart.press('Escape');
    await load.locator('[data-chart-tooltip]').waitFor({ state: 'hidden' });

    await load.getByText('Forecast · 0 TRIMP', { exact: true }).waitFor();
    await load.getByRole('button', { name: '+10 TRIMP', exact: true }).click();
    await load.getByText('Simulation · 10 TRIMP', { exact: true }).waitFor();
    await load.getByRole('button', { name: 'Rest day', exact: true }).click();
    await load.getByText('Forecast · 0 TRIMP', { exact: true }).waitFor();
    await load.getByRole('button', { name: '+10 TRIMP', exact: true }).click();
    await load.getByRole('button', { name: 'Reset simulation' }).click();
    await load.getByText('Forecast · 0 TRIMP', { exact: true }).waitFor();
    await dayPicker.press('Home');
    await expect.poll(() => dayPicker.inputValue()).toBe('0');
    expect(await load.getByText(/^Forecast\b/).count()).toBe(0);

    // A shorter range: fewer weeks.
    await load.getByRole('button', { name: '6 weeks' }).click();
    await expect.poll(() => load.getByRole('button', { name: '6 weeks' }).getAttribute('aria-pressed')).toBe('true');
    await expect.poll(() => load.getByRole('listitem').count()).toBeLessThanOrEqual(7);
    expect(errors).toEqual([]);
    await close();
  });

  it('charts the VO2max trend, Apple values filled and estimates marked', async () => {
    const user = await newUser();
    const utcDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
    await call(user, 'PUT', `/me/thresholds/${utcDay(-60)}`, { hrMax: 190, hrRest: 50 });
    const reading = {
      measuredAt: new Date(Date.now() - 10 * DAY).toISOString(),
      timeZone: 'Europe/Berlin',
      value: 48.5,
      source: 'apple_health',
      externalId: randomUUID().toUpperCase(),
    };
    const mutation = { mutationId: randomUUID(), entity: 'vo2max_reading', entityId: randomUUID(), op: 'upsert' };
    await call(user, 'POST', '/sync/push', { mutations: [{ ...mutation, payload: reading }] });
    // A steady 50-minute run three days ago: estimated on ingest.
    await seed(user, [{ sport: 'run', startedAt: new Date(Date.now() - 3 * DAY), distanceM: 10_000, durationS: 3000 }]);
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance`);
    const vo2max = page.getByRole('region', { name: 'VO2max' });
    await vo2max.getByRole('img', { name: /^VO2max over the selected range, 2 days with a value/ }).waitFor();
    const text = await vo2max.textContent();
    expect(text).toContain('(estimate)');
    expect(text).toContain('Apple Health');
    expect(text).toContain('Hollow points are estimates');
    expect(await vo2max.locator('circle').count()).toBe(2);
    expect(errors).toEqual([]);
    await close();
  });

  it('shows the Apple value, not the estimate, on a day with both', async () => {
    const user = await newUser();
    const utcDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
    await call(user, 'PUT', `/me/thresholds/${utcDay(-60)}`, { hrMax: 190, hrRest: 50 });
    // Midday UTC three days ago: the same Berlin day for the reading and the run.
    const sameDay = new Date(`${utcDay(-3)}T12:00:00Z`);
    const reading = {
      measuredAt: sameDay.toISOString(),
      timeZone: 'Europe/Berlin',
      value: 48.5,
      source: 'apple_health',
      externalId: randomUUID().toUpperCase(),
    };
    const mutation = { mutationId: randomUUID(), entity: 'vo2max_reading', entityId: randomUUID(), op: 'upsert' };
    // Seed the run first so the chart can confirm its estimate before the Apple reading takes precedence.
    await seed(user, [
      { sport: 'run', startedAt: new Date(sameDay.getTime() + 3_600_000), distanceM: 10_000, durationS: 3000 },
    ]);
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance`);
    const vo2max = page.getByRole('region', { name: 'VO2max' });
    await vo2max.getByRole('img', { name: /^VO2max over the selected range, 1 days with a value/ }).waitFor();
    expect(await vo2max.textContent()).toContain('(estimate)');

    await call(user, 'POST', '/sync/push', { mutations: [{ ...mutation, payload: reading }] });
    await page.reload();
    await vo2max
      .getByRole('img', { name: /^VO2max over the selected range, 1 days with a value\. Latest: 48\.5 ml\/kg\/min/ })
      .waitFor();
    expect(await vo2max.textContent()).not.toContain('(estimate)');
    expect(await vo2max.locator('circle').count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it('shows the month calendar with today marked', async () => {
    const user = await newUser();
    await seed(user, [{ sport: 'run', startedAt: new Date(Date.now() - 1000), distanceM: 8200, durationS: 2700 }]);
    const { page, errors, close } = await open(user);
    await page.goto(`${origin}/endurance?view=calendar`);
    const calendar = page.getByRole('table');
    const today = calendar.locator('td[aria-current="date"]');
    await today.getByText('8.2 km Run').waitFor();
    expect(await page.getByRole('link', { name: 'Calendar' }).getAttribute('aria-current')).toBe('page');

    // The previous month has no activities.
    const title = await page.locator('#calendar-title').textContent();
    await page.getByRole('link', { name: 'Previous month' }).click();
    await expect.poll(() => page.locator('#calendar-title').textContent()).not.toBe(title);
    expect(await calendar.locator('td button').count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  });

  it('reads a day of the calendar on a 320 px phone, by keyboard too', async () => {
    const user = await newUser();
    await seed(user, [
      { sport: 'run', startedAt: new Date(Date.now() - 1000), distanceM: 8200, durationS: 2700, title: 'Easy run' },
    ]);
    const { page, errors, close } = await open(user, { width: 320, height: 640 });
    await page.goto(`${origin}/endurance?view=calendar`);
    const day = page.locator('td[aria-current="date"] button');
    await day.waitFor();
    await page.waitForLoadState('networkidle');
    // Only bars in the cell: the labels are there for screen readers alone.
    expect((await day.getByText('8.2 km Run').boundingBox())?.width).toBeLessThanOrEqual(1);
    expect(await day.getAttribute('aria-pressed')).toBe('false');
    await day.focus();
    await page.keyboard.press('Enter');
    expect(await day.getAttribute('aria-pressed')).toBe('true');
    const details = page.locator('#calendar-day');
    await details.getByRole('heading').waitFor();
    expect(await details.textContent()).toContain('8.2 km Run');
    expect(await details.textContent()).toContain('Easy run');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // Pressed again, the day closes.
    await page.keyboard.press('Enter');
    await details.getByRole('heading').waitFor({ state: 'detached' });
    expect(errors).toEqual([]);
    await close();
  });

  it('shows the consent notice instead of the health data without consent, and reflows at 320 px', async () => {
    const user = await newUser({ consent: false });
    const { page, errors, close } = await open(user, { width: 320, height: 640 });
    await page.goto(`${origin}/endurance`);
    // The activity reads answer 403 consent_required (#351): the page reads only the index (#516), no load errors.
    await page.getByRole('status').filter({ hasText: 'Health data processing is off' }).waitFor();
    await page.getByRole('region', { name: 'Your activities' }).getByText('No activities stored.').waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
    expect(await page.getByText('No personal records yet.').count()).toBe(0);
    expect(await page.getByRole('region', { name: 'VO2max' }).count()).toBe(0);
    expect(await page.getByRole('link', { name: 'Manage consent' }).first().getAttribute('href')).toBe(
      '/profile#consent-title',
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // The calendar view shows the same.
    await page.goto(`${origin}/endurance?view=calendar`);
    await page.getByRole('region', { name: 'Your activities' }).waitFor();
    expect(await page.getByRole('table').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.waitForLoadState('networkidle');
    expect(errors).toEqual([]);
    await close();
  });

  it('lists only start times once the consent is withdrawn, to revoke a share link and delete, also at 320 px', async () => {
    const user = await newUser();
    const title = 'Long Sunday run along the whole northern shore of the fjord and back over the ridge';
    await seed(user, [
      { sport: 'run', startedAt: new Date(Date.now() - DAY), distanceM: 32_400, durationS: 11_520, title },
    ]);
    const { page, errors, close } = await open(user, { width: 320, height: 640 });
    await page.goto(`${origin}/endurance`);
    await items(page).getByRole('heading', { name: title }).waitFor();
    expect(await items(page).first().textContent()).toContain('32.4 km');
    const [activity] = (await call(user, 'GET', '/activities')).items as { id: string }[];
    await call(user, 'PUT', `/activities/${activity!.id}/share`, {});
    // Withdrawn after the activity was stored: only export and deletion stay available (#351), so the list is gone,
    // but the index lists when it started and that it has a share link (#516).
    await call(user, 'PUT', '/me/consents/health_data', { granted: false, source: 'web' });
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Health data processing is off' }).waitFor();
    const index = page.getByRole('region', { name: 'Your activities' });
    await index.getByText('Share link').waitFor();
    expect(await page.getByText(title).count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    // Each links to its page, which revokes the link and deletes the activity (activity-detail.test.ts).
    expect(await index.getByRole('link').first().getAttribute('href')).toBe(`/endurance/${activity!.id}`);
    expect(errors).toEqual([]);
    await close();
  });

  it('sends a signed-out visitor to sign-in', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${origin}/endurance`);
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fendurance`);
    await context.close();
  });
});
