// Activity detail (task 1.6, #43) end to end: MapLibre map via the first-party tile proxy, stream charts, splits
// and laps, metadata editing with persistence & conflict handling, deletion, 320 px reflow, and strict network checks
// (zero third-party tile/map requests and zero Referer headers).
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { consentVersions, STREAM_FORMAT } from '@enduva/contracts';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localStack, newSession, startApi } from './local-stack';
import { startPreviewOnFreePort } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

type User = Awaited<ReturnType<typeof newSession>>;

interface TileRequestRecord {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

// Minimal 1x1 transparent PNG so raster tile requests succeed cleanly.
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

type TileProxyMode = 'ok' | 'redirect-tile' | 'fail-tile' | 'hang-style';

/** Second recording origin used to verify redirected tile responses never reach a third party. */
async function startThirdPartyTrap() {
  const requests: TileRequestRecord[] = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? '/', headers: { ...req.headers } });
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*' });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    clear: () => {
      requests.length = 0;
    },
    stop: () => {
      server.close();
    },
  };
}

/**
 * Local stand-in for the first-party tile proxy (`deploy/tiles.nginx.conf.template`): serves a valid MapLibre v8
 * style referencing only its own origin (both vector and raster tile sources) and records every incoming request.
 */
async function startTileProxy(thirdPartyOrigin: string) {
  const requests: TileRequestRecord[] = [];
  let tileOrigin = '';
  let mode: TileProxyMode = 'ok';
  const heldResponses = new Set<import('node:http').ServerResponse>();

  const releaseHeld = () => {
    for (const res of heldResponses) {
      if (!res.writableEnded) res.destroy();
    }
    heldResponses.clear();
  };

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    requests.push({ url, headers: { ...req.headers } });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (url === '/styles/liberty') {
      if (mode === 'hang-style') {
        heldResponses.add(res);
        req.on('close', () => heldResponses.delete(res));
        return;
      }
      const style = {
        version: 8,
        name: 'Enduva Test Liberty',
        sources: {
          openmaptiles: {
            type: 'vector',
            tiles: [`${tileOrigin}/planet/test/{z}/{x}/{y}.pbf`],
            minzoom: 0,
            maxzoom: 14,
          },
          natural_earth: {
            type: 'raster',
            tiles: [`${tileOrigin}/natural_earth/test/{z}/{x}/{y}.png`],
            tileSize: 256,
            minzoom: 0,
            maxzoom: 6,
          },
        },
        layers: [
          { id: 'background', type: 'background', paint: { 'background-color': '#F1F4F7' } },
          { id: 'earth', type: 'raster', source: 'natural_earth', maxzoom: 7 },
          {
            id: 'roads',
            type: 'line',
            source: 'openmaptiles',
            'source-layer': 'transportation',
            paint: { 'line-color': '#C1C7CE', 'line-width': 1 },
          },
        ],
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(style));
      return;
    }

    if (url.startsWith('/planet/') || url.startsWith('/natural_earth/')) {
      if (mode === 'redirect-tile') {
        res.writeHead(302, { Location: `${thirdPartyOrigin}/redirected-tile.pbf` });
        res.end();
        return;
      }
      if (mode === 'fail-tile') {
        res.writeHead(503);
        res.end();
        return;
      }
      if (url.startsWith('/natural_earth/') && url.endsWith('.png')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(ONE_PX_PNG);
        return;
      }
      if (url.startsWith('/planet/') && url.endsWith('.pbf')) {
        res.writeHead(204);
        res.end();
        return;
      }
    }

    res.writeHead(404);
    res.end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  tileOrigin = `http://127.0.0.1:${port}`;
  return {
    origin: tileOrigin,
    styleUrl: `${tileOrigin}/styles/liberty`,
    requests,
    setMode: (next: TileProxyMode) => {
      releaseHeld();
      mode = next;
    },
    clear: () => {
      requests.length = 0;
    },
    stop: () => {
      releaseHeld();
      server.close();
    },
  };
}

let origin = '';
let apiUrl = '';
let thirdPartyTrap: Awaited<ReturnType<typeof startThirdPartyTrap>>;
let tileProxy: Awaited<ReturnType<typeof startTileProxy>>;
const stops: (() => void)[] = [];
let browser: Browser;

beforeAll(async () => {
  if (stack === undefined) return;
  const api = await startApi(stack);
  apiUrl = api.url;
  stops.push(api.stop);
  thirdPartyTrap = await startThirdPartyTrap();
  stops.push(thirdPartyTrap.stop);
  tileProxy = await startTileProxy(thirdPartyTrap.origin);
  stops.push(tileProxy.stop);

  const preview = await startPreviewOnFreePort((webOrigin) => ({
    ENDUVA_API_URL: api.url,
    ENDUVA_AUTH_URL: stack.authUrl,
    ENDUVA_AUTH_PUBLISHABLE_KEY: stack.publishableKey,
    ENDUVA_WEB_ORIGIN: webOrigin,
    ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
    ENDUVA_MAP_STYLE_URL: tileProxy.styleUrl,
  }));
  origin = preview.origin;
  stops.push(preview.stop);
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  for (const stop of stops) stop();
});

const call = async (user: User, method: string, path: string, body: object) => {
  const res = await fetch(`${apiUrl}/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, `${method} ${path}`).toBe(200);
  return res.json() as Promise<Record<string, unknown>>;
};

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

/** Seeds a realistic 3.2 km run in Berlin with GPS loop, HR, speed, altitude, power (ignored in v1), and 2 laps. */
async function seedFixtureActivity(user: User, { withStream = true, title = 'Tempo run by the lake' } = {}) {
  const activityId = randomUUID();
  const { results } = (await call(user, 'POST', '/sync/push', {
    mutations: [
      {
        mutationId: randomUUID(),
        entity: 'activity',
        entityId: activityId,
        op: 'upsert',
        payload: {
          sport: 'run',
          startedAt: new Date(Date.now() - 3600_000).toISOString(),
          timeZone: 'Europe/Berlin',
          durationS: 960,
          movingTimeS: 920,
          distanceM: 3200,
          elevationGainM: 48,
          avgHeartRate: 158,
          maxHeartRate: 174,
          avgSpeedMps: 3.48,
          avgCadence: 178,
          energyKcal: 260,
          rpe: 7,
          title,
          description: 'Steady tempo loop along the fjord path.',
          privateNotes: 'Left calf felt slightly tight near the finish.',
          source: 'healthkit',
          externalId: randomUUID().toUpperCase(),
          device: 'Apple Watch Ultra 2',
          laps: [
            {
              index: 0,
              kind: 'device_lap',
              startOffsetS: 0,
              durationS: 460,
              distanceM: 1600,
              avgHeartRate: 154,
              avgSpeedMps: 3.48,
            },
            {
              index: 1,
              kind: 'device_lap',
              startOffsetS: 460,
              durationS: 460,
              distanceM: 1600,
              avgHeartRate: 162,
              avgSpeedMps: 3.48,
            },
          ],
        },
      },
    ],
  })) as { results: { status: string }[] };
  expect(results[0]?.status).toBe('applied');

  if (withStream) {
    // 920 samples at 1 Hz over a 3.2 km loop in Berlin.
    const count = 920;
    const time = Array.from({ length: count }, (_, i) => i);
    const distance = time.map((t) => (t / (count - 1)) * 3200);
    const lat = time.map((t) => 52.52 + 0.004 * Math.sin((2 * Math.PI * t) / count));
    const lng = time.map((t) => 13.405 + 0.006 * (1 - Math.cos((2 * Math.PI * t) / count)));
    const altitude = time.map((t) => 34 + 24 * Math.sin((Math.PI * t) / count));
    const heartRate = time.map((t) => Math.round(145 + 24 * (t / count)));
    const speed = time.map((t) => 3.3 + 0.4 * (t / count));
    const power = time.map((t) => 220 + (t % 30));

    const gz = gzipSync(
      JSON.stringify({
        format: STREAM_FORMAT,
        time,
        lat,
        lng,
        altitude,
        distance,
        heartRate,
        speed,
        power,
      }),
    );
    const upload = await fetch(`${apiUrl}/v1/activities/${activityId}/streams`, {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${user.accessToken}`,
        'content-type': 'application/gzip',
      },
      body: gz,
    });
    expect(upload.status).toBe(200);
  }

  return activityId;
}

async function open(user: User, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ locale: 'en-US', viewport });
  const tokens = Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString(
    'base64url',
  );
  await context.addCookies([
    { name: 'enduva-login', value: 'a.E2Edetail0000000', url: origin },
    { name: 'enduva-session-a', value: `E2Edetail0000000.${tokens}`, url: origin },
  ]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

describe.skipIf(stack === undefined)(`activity detail (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('renders map, charts, splits, edits metadata across reload, and enforces zero third-party requests & zero Referer', async () => {
    const user = await newUser();
    const activityId = await seedFixtureActivity(user);
    tileProxy.clear();

    const { page, errors, close } = await open(user);
    const seenRequests: { url: string; referer: string | undefined }[] = [];
    page.on('request', (req) => {
      seenRequests.push({ url: req.url(), referer: req.headers()['referer'] });
    });

    // Navigate from /endurance list -> activity detail (verifies client-side nav + ActivityList link + meta referrer!).
    await page.goto(`${origin}/endurance`);
    await page.getByRole('link', { name: 'Tempo run by the lake' }).click();
    await page.waitForURL(`${origin}/endurance/${activityId}`);
    await page.getByRole('heading', { level: 1, name: 'Tempo run by the lake' }).waitFor();

    // Wait for MapLibre to load its style + tiles (or graceful fallback if WebGL is disabled).
    await expect
      .poll(() => page.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 15_000 })
      .toMatch(/^(ready|fallback)$/);
    await page.waitForLoadState('networkidle');

    // Network check 1: every HTTP(S) request goes strictly to our app origin or first-party tile proxy.
    const allowedOrigins = new Set([origin, tileProxy.origin]);
    const thirdParty = seenRequests.filter(({ url }) => {
      if (url.startsWith('blob:') || url.startsWith('data:')) return false;
      return !allowedOrigins.has(new URL(url).origin);
    });
    expect(thirdParty).toEqual([]);

    // Network check 2: tile proxy actually received requests (style + tiles) and NONE carried a Referer header.
    // Chromium's synchronous CDP request headers may report `referer: ''` for `referrerPolicy: 'no-referrer'`;
    // the server-side check confirms no `Referer` header is sent on the wire at all.
    const browserTileRequests = seenRequests.filter(({ url }) => url.startsWith(tileProxy.origin));
    expect(browserTileRequests.length).toBeGreaterThan(0);
    expect(browserTileRequests.filter((r) => Boolean(r.referer))).toEqual([]);
    expect(tileProxy.requests.length).toBeGreaterThan(0);
    expect(tileProxy.requests.some((r) => r.url === '/styles/liberty')).toBe(true);
    expect(tileProxy.requests.some((r) => r.url.startsWith('/planet/') || r.url.startsWith('/natural_earth/'))).toBe(
      true,
    );
    expect(tileProxy.requests.filter((r) => 'referer' in r.headers)).toEqual([]);

    // Verify metrics, description, private notes, RPE.
    const bodyText = await page.locator('main').textContent();
    expect(bodyText).toContain('3.2 km');
    expect(bodyText).toContain('15:20');
    expect(bodyText).toContain('158 bpm');
    expect(bodyText).toContain('Max 174 bpm');
    expect(bodyText).toContain('+48 m');
    expect(bodyText).toContain('178 spm');
    expect(bodyText).toContain('260 kcal');
    expect(bodyText).toContain('RPE 7 / 10');
    expect(bodyText).toContain('Steady tempo loop along the fjord path.');
    expect(bodyText).toContain('Left calf felt slightly tight near the finish.');

    // Verify charts (Pace, Heart rate, Elevation — and NO Power chart!).
    const charts = page.getByRole('region', { name: 'Activity charts' });
    await charts.getByRole('heading', { name: 'Pace (min/km)' }).waitFor();
    await charts.getByRole('heading', { name: 'Heart rate' }).waitFor();
    await charts.getByRole('heading', { name: 'Elevation' }).waitFor();
    expect(await charts.getByRole('heading', { name: /Power/i }).count()).toBe(0);
    expect(await charts.locator('svg[role="img"]').count()).toBe(3);

    const pace = charts.locator('svg[role="img"]').first();
    const announcers = charts.locator('[aria-live="polite"]');
    expect(await announcers.count()).toBe(3);
    await pace.press('Home');
    await expect.poll(async () => (await announcers.allTextContents()).filter(Boolean).length).toBe(1);
    await expect.poll(() => charts.locator('[data-chart-crosshair]').count()).toBe(3);
    await pace.press('ArrowRight');
    await expect.poll(() => charts.locator('[data-chart-tooltip]').count()).toBe(3);
    await charts.getByRole('button', { name: 'Zoom in streams' }).click();
    await charts.getByRole('button', { name: 'Reset zoom' }).click();
    await charts.getByRole('button', { name: 'Reset zoom' }).waitFor({ state: 'hidden' });

    // Verify heart-rate zone distribution card (5 zones + transparent basis label).
    const hrZones = page.getByRole('region', { name: 'Heart rate zones' });
    await hrZones.getByText('Z1 · Recovery').waitFor();
    expect(await hrZones.getByRole('listitem').count()).toBe(5);
    expect(await hrZones.textContent()).toContain('Estimated from recorded max heart rate');

    // Verify splits table (4 splits for 3.2 km) and laps toggle (2 laps).
    const splits = page.getByRole('region', { name: 'Splits' });
    expect(await splits.locator('tbody tr').count()).toBe(4);
    await splits.getByRole('button', { name: 'Laps' }).click();
    const laps = page.getByRole('region', { name: 'Laps' });
    expect(await laps.locator('tbody tr').count()).toBe(2);

    // Edit metadata and verify persistence across full page reload (and zero Referer on SSR direct load too!).
    await page.getByRole('button', { name: 'Edit activity' }).click();
    await page.getByLabel('Title').fill('Evening progression run');
    await page.getByLabel('Sport').selectOption('hike');
    await page.getByLabel('Perceived exertion (RPE 1–10)').selectOption('8');
    await page.getByLabel('Description').fill('Strong negative split on the way back.');
    await page.getByLabel('Private note (only visible to you)').fill('Shoes felt great.');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();

    // Reload directly to verify persistence + SSR Referrer-Policy header.
    const reloadRes = await page.reload();
    expect(reloadRes?.headers()['referrer-policy']).toBe('no-referrer');
    await page.getByRole('heading', { level: 1, name: 'Evening progression run' }).waitFor();
    const afterReload = await page.locator('main').textContent();
    expect(afterReload).toContain('RPE 8 / 10');
    expect(afterReload).toContain('Strong negative split on the way back.');
    expect(afterReload).toContain('Shoes felt great.');

    // Re-check all recorded tile requests (now including direct SSR reload) still have zero Referer on the wire.
    expect(tileProxy.requests.filter((r) => 'referer' in r.headers)).toEqual([]);

    // Verify ETag 412 conflict handling: open edit panel, mutate via API behind the scenes, then attempt to save.
    await page.getByRole('button', { name: 'Edit activity' }).click();
    const currentRes = await fetch(`${apiUrl}/v1/activities/${activityId}`, {
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    const currentEtag = currentRes.headers.get('etag')!;
    const remotePatch = await fetch(`${apiUrl}/v1/activities/${activityId}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${user.accessToken}`,
        'content-type': 'application/json',
        'if-match': currentEtag,
      },
      body: JSON.stringify({ title: 'Updated from another device' }),
    });
    expect(remotePatch.status).toBe(200);

    await page.getByLabel('Title').fill('Stale tab edit');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByRole('alert').filter({ hasText: 'This activity was changed somewhere else.' }).waitFor();
    expect(await page.getByLabel('Title').inputValue()).toBe('Updated from another device');

    expect(errors).toEqual([]);
    await close();
  });

  it('handles missing streams, reflows at 320 px in light and dark, deletes an activity, and hides it without consent', async () => {
    const user = await newUser();
    const activityId = await seedFixtureActivity(user, { withStream: false, title: 'Indoor treadmill run' });
    const { page, errors, close } = await open(user, { width: 320, height: 640 });

    await page.goto(`${origin}/endurance/${activityId}`);
    await page.getByRole('heading', { level: 1, name: 'Indoor treadmill run' }).waitFor();
    await page.getByText('No GPS route is currently available for this activity.').waitFor();
    await page.getByText('No time-series sensor data was recorded for this activity.').waitFor();
    await page.getByText('No heart-rate time series was recorded for this activity.').waitFor();
    // No AI provider on the local stack: the analysis section says so quietly.
    await page.getByRole('heading', { level: 2, name: 'AI analysis' }).waitFor();
    await page.getByText("AI analysis isn't available right now.").waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await page.emulateMedia({ colorScheme: 'dark' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    // Delete with two-step confirmation.
    await page.getByRole('button', { name: 'Delete activity…' }).click();
    await page.getByRole('button', { name: 'Delete activity', exact: true }).click();
    await page.waitForURL(`${origin}/endurance`);

    // Visiting the deleted activity shows the localized not-found state.
    await page.goto(`${origin}/endurance/${activityId}`);
    await page.getByRole('heading', { level: 1, name: 'Activity not found' }).waitFor();

    // Without the health-data consent the detail is not read at all (#351): a consent hint, no activity data, and
    // still the deletion (#516).
    const other = await seedFixtureActivity(user, { withStream: false, title: 'Hidden after withdrawal' });
    const share = (await call(user, 'PUT', `/activities/${other}/share`, {})) as { token: string };
    await call(user, 'PUT', '/me/consents/health_data', { granted: false, source: 'web' });
    await page.goto(`${origin}/endurance/${other}`);
    await page.getByText('this activity is hidden', { exact: false }).waitFor();
    expect(await page.getByText('Hidden after withdrawal').count()).toBe(0);
    await page.getByRole('button', { name: 'Revoke link' }).waitFor();
    // The revoke-only card knows only that a link exists: the token never reaches the browser.
    expect(await page.content()).not.toContain(share.token);
    await page.getByRole('button', { name: 'Revoke link' }).click();
    await page.getByRole('status').filter({ hasText: 'Share link revoked.' }).waitFor();
    await page.getByRole('button', { name: 'Delete activity…' }).click();
    await page.getByRole('button', { name: 'Delete activity', exact: true }).click();
    await page.waitForURL(`${origin}/endurance`);
    await page.getByRole('region', { name: 'Your activities' }).getByText('No activities stored.').waitFor();

    expect(errors).toEqual([]);
    await close();
  });

  it('blocks redirected tile requests to third-party origins and falls back on delayed or hanging tile failures', async () => {
    const user = await newUser();
    const activityId = await seedFixtureActivity(user, { title: 'Fallback resilience run' });
    const fallbackText = 'Interactive map tiles are unavailable right now. Showing route outline.';

    // 1. Tile proxy returns 302 to a second recording origin: browser must never contact the second origin and must fall back.
    tileProxy.clear();
    thirdPartyTrap.clear();
    tileProxy.setMode('redirect-tile');
    try {
      const { page, errors, close } = await open(user);
      await page.goto(`${origin}/endurance/${activityId}`);
      await expect
        .poll(() => page.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 10_000 })
        .toBe('fallback');
      await page.getByText(fallbackText).waitFor();
      expect(tileProxy.requests.some((r) => r.url.startsWith('/planet/') || r.url.startsWith('/natural_earth/'))).toBe(
        true,
      );
      expect(thirdPartyTrap.requests).toEqual([]);
      expect(errors).toEqual([]);
      await close();

      // 2. Map loads cleanly first, then tile proxy fails with 503 during zoom: must transition from ready -> fallback.
      tileProxy.setMode('ok');
      const delayed = await open(user);
      await delayed.page.goto(`${origin}/endurance/${activityId}`);
      await expect
        .poll(() => delayed.page.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 15_000 })
        .toBe('ready');

      tileProxy.setMode('fail-tile');
      await delayed.page.locator('[data-map-status]').getByRole('button', { name: 'Zoom in', exact: true }).click();
      await expect
        .poll(() => delayed.page.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 10_000 })
        .toBe('fallback');
      await delayed.page.getByText(fallbackText).waitFor();
      expect(delayed.errors).toEqual([]);
      await delayed.close();

      // 3. Hanging initial style request must settle to fallback via the bounded timeout instead of staying in loading.
      tileProxy.setMode('hang-style');
      const hung = await open(user);
      await hung.page.goto(`${origin}/endurance/${activityId}`);
      await expect
        .poll(() => hung.page.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 12_000 })
        .toBe('fallback');
      await hung.page.getByText(fallbackText).waitFor();
      expect(hung.errors).toEqual([]);
      await hung.close();
    } finally {
      tileProxy.setMode('ok');
    }
  }, 60_000);

  it('redirects a signed-out visitor to sign-in', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const id = randomUUID();
    await page.goto(`${origin}/endurance/${id}`);
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fendurance%2F${id}`);
    await context.close();
  });
});
