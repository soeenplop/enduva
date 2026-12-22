// Public share links & privacy zones (task 1.10b, #47) end to end:
// - Privacy zone CRUD on `/profile`
// - Share panel on `/endurance/$activityId` (route & HR off by default, redacted route preview before publishing)
// - Unauthenticated `/s/$token` (allowlisted fields only, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
//   `X-Robots-Tag: noindex, nofollow`, disjoint multi-segment map)
// - Browser network tile check on BOTH share preview and `/s/$token`: mathematically verifies zero requested map tiles
//   overlap the user's privacy zone
// - Consent withdrawal keeps viewing & revocation working; immediate revocation yields HTTP 404 + `no-store`
// - 320 px responsive reflow in light and dark modes on `/s/$token`
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { consentVersions, STREAM_FORMAT } from '@enduva/contracts';
import { haversineMetres } from '@enduva/domain';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freePort, localStack, newSession, startApi } from './local-stack';
import { startPreview } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

type User = Awaited<ReturnType<typeof newSession>>;

interface TileRequestRecord {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

interface ParsedTile {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly url: string;
}

const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const TILE_PATH_RE = /\/(?:planet|natural_earth)\/test\/(\d+)\/(\d+)\/(\d+)\.(?:pbf|png)$/;

/** Converts a slippy-map tile `(z, x, y)` to its WGS84 bounding box `[west, south, east, north]`. */
function tileToWgs84Bounds(
  z: number,
  x: number,
  y: number,
): [west: number, south: number, east: number, north: number] {
  const n = 2 ** z;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const latFromTileY = (ty: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  const north = latFromTileY(y);
  const south = latFromTileY(y + 1);
  return [west, south, east, north];
}

/** True when the tile's WGS84 rectangle intersects the circular privacy zone `(centerLat, centerLng, radiusM)`. */
function tileOverlapsPrivacyZone(
  tile: ParsedTile,
  zone: { readonly centerLat: number; readonly centerLng: number; readonly radiusM: number },
): boolean {
  const [west, south, east, north] = tileToWgs84Bounds(tile.z, tile.x, tile.y);
  const clampedLat = Math.max(south, Math.min(zone.centerLat, north));
  const clampedLng = Math.max(west, Math.min(zone.centerLng, east));
  return haversineMetres(zone.centerLat, zone.centerLng, clampedLat, clampedLng) <= zone.radiusM;
}

function parseTileRequests(requests: readonly TileRequestRecord[]): ParsedTile[] {
  const tiles: ParsedTile[] = [];
  for (const req of requests) {
    const match = TILE_PATH_RE.exec(req.url);
    if (match === null) continue;
    tiles.push({ z: Number(match[1]), x: Number(match[2]), y: Number(match[3]), url: req.url });
  }
  return tiles;
}

/** First-party tile proxy stand-in serving a MapLibre v8 style with vector tiles and recording all requests. */
async function startTileProxy() {
  const requests: TileRequestRecord[] = [];
  let tileOrigin = '';

  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    requests.push({ url, headers: { ...req.headers } });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (url === '/styles/liberty') {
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
    clear: () => {
      requests.length = 0;
    },
    stop: () => {
      server.close();
    },
  };
}

let origin = '';
let apiUrl = '';
let tileProxy: Awaited<ReturnType<typeof startTileProxy>>;
const stops: (() => void)[] = [];
let browser: Browser;

beforeAll(async () => {
  if (stack === undefined) return;
  const api = await startApi(stack);
  apiUrl = api.url;
  stops.push(api.stop);
  tileProxy = await startTileProxy();
  stops.push(tileProxy.stop);

  const port = await freePort();
  const preview = await startPreview(
    {
      ENDUVA_API_URL: api.url,
      ENDUVA_AUTH_URL: stack.authUrl,
      ENDUVA_AUTH_PUBLISHABLE_KEY: stack.publishableKey,
      ENDUVA_WEB_ORIGIN: `http://127.0.0.1:${port}`,
      ENDUVA_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      ENDUVA_MAP_STYLE_URL: tileProxy.styleUrl,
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

const call = async (user: User, method: string, path: string, body: object) => {
  const res = await fetch(`${apiUrl}/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${user.accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, `${method} ${path}`).toBe(200);
  return res.json() as Promise<Record<string, unknown>>;
};

async function newUser() {
  const user = await newSession(stack!);
  await call(user, 'PUT', '/me/consents/health_data', {
    granted: true,
    consentVersion: consentVersions.health_data,
    source: 'web',
  });
  return user;
}

const HOME_ZONE = {
  label: 'Home',
  updatedLabel: 'Home base',
  centerLat: 52.52,
  centerLng: 13.3,
  initialRadiusM: 500,
  updatedRadiusM: 600,
} as const;

/**
 * Seeds a run whose GPS track visits Home (52.52, 13.30 — inside the privacy zone) at the start and midpoint,
 * producing TWO disjoint surviving park segments ~12 km east (52.520..52.525, 13.480..13.497).
 * Unredacted bounds would include Home, whereas redacted bounds fit cleanly around the east park segments at zoom ~13-14.
 */
async function seedShareableActivity(user: User, title = 'Morning fjord intervals') {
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
          durationS: 900,
          movingTimeS: 870,
          distanceM: 3100,
          elevationGainM: 42,
          avgHeartRate: 161,
          maxHeartRate: 179,
          avgSpeedMps: 3.56,
          avgCadence: 180,
          energyKcal: 255,
          rpe: 8,
          title,
          description: 'Two fast park blocks along the ridge.',
          privateNotes: 'SUPER_SECRET_PRIVATE_NOTE_NEVER_SHARED',
          source: 'healthkit',
          externalId: randomUUID().toUpperCase(),
          device: 'SECRET_DEVICE_SERIAL_999',
          laps: [],
        },
      },
    ],
  })) as { results: { status: string }[] };
  expect(results[0]?.status).toBe('applied');

  const lat: number[] = [];
  const lng: number[] = [];
  // 20 points inside Home privacy zone (52.52, 13.30) -> redacted.
  for (let i = 0; i < 20; i += 1) {
    lat.push(HOME_ZONE.centerLat + i * 0.00005);
    lng.push(HOME_ZONE.centerLng + i * 0.00005);
  }
  // 30 points along Park Segment 1 (~1.1 km east of Home) -> survives as Segment 1.
  for (let i = 0; i < 30; i += 1) {
    lat.push(52.52 + (i / 29) * 0.001);
    lng.push(13.48 + (i / 29) * 0.014);
  }
  // 10 points back inside Home privacy zone -> redacted, splitting the route into 2 disjoint segments.
  for (let i = 0; i < 10; i += 1) {
    lat.push(HOME_ZONE.centerLat - i * 0.00005);
    lng.push(HOME_ZONE.centerLng + i * 0.00005);
  }
  // 30 points along Park Segment 2 (~0.5 km north of Segment 1) -> survives as Segment 2.
  for (let i = 0; i < 30; i += 1) {
    lat.push(52.524 + (i / 29) * 0.001);
    lng.push(13.482 + (i / 29) * 0.015);
  }

  const count = lat.length;
  const time = Array.from({ length: count }, (_, i) => i * 10);
  const distance = time.map((_, i) => (i / (count - 1)) * 3100);
  const altitude = time.map((_, i) => 35 + 15 * Math.sin((Math.PI * i) / count));
  const heartRate = time.map((_, i) => Math.round(150 + 25 * (i / count)));
  const speed = time.map(() => 3.56);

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

  return activityId;
}

async function openSignedIn(user: User, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ locale: 'en-US', viewport });
  const tokens = Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString(
    'base64url',
  );
  await context.addCookies([
    { name: 'enduva-login', value: 'a.E2Eshare00000000', url: origin },
    { name: 'enduva-session-a', value: `E2Eshare00000000.${tokens}`, url: origin },
  ]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

describe.skipIf(stack === undefined)(
  `public share links & privacy zones (local Supabase${stack ? '' : ': SKIPPED, not running'})`,
  () => {
    it('manages privacy zones, previews redacted route, serves unauthenticated /s/$token with zero privacy-zone tiles, and revokes to immediate 404', async () => {
      const user = await newUser();
      const activityId = await seedShareableActivity(user);
      const owner = await openSignedIn(user);

      // 1. Privacy zones CRUD on `/profile`.
      await owner.page.goto(`${origin}/profile`);
      const zonesSection = owner.page.getByRole('region', { name: 'Privacy zones' });
      await zonesSection.getByText('No privacy zones yet.').waitFor();

      await zonesSection.getByRole('button', { name: 'Add privacy zone' }).click();
      await zonesSection.getByLabel('Name').fill(HOME_ZONE.label);
      await zonesSection.getByLabel('Latitude').fill(String(HOME_ZONE.centerLat));
      await zonesSection.getByLabel('Longitude').fill(String(HOME_ZONE.centerLng));
      await zonesSection.getByLabel('Radius (m)').fill(String(HOME_ZONE.initialRadiusM));
      await zonesSection.getByRole('button', { name: 'Create zone' }).click();
      await zonesSection.getByRole('status').filter({ hasText: 'Privacy zone added.' }).waitFor();
      await zonesSection.getByText('500 m radius').waitFor();

      // Edit the privacy zone and confirm persistence across reload.
      await zonesSection.getByRole('button', { name: 'Edit' }).click();
      await zonesSection.getByLabel('Name').fill(HOME_ZONE.updatedLabel);
      await zonesSection.getByLabel('Radius (m)').fill(String(HOME_ZONE.updatedRadiusM));
      await zonesSection.getByRole('button', { name: 'Save zone' }).click();
      await zonesSection.getByRole('status').filter({ hasText: 'Privacy zone saved.' }).waitFor();

      // Add a temporary second zone and delete it (verifies 204 DELETE handling).
      await zonesSection.getByRole('button', { name: 'Add privacy zone' }).click();
      await zonesSection.getByLabel('Name').fill('Temp work zone');
      await zonesSection.getByLabel('Latitude').fill('48.137');
      await zonesSection.getByLabel('Longitude').fill('11.575');
      await zonesSection.getByLabel('Radius (m)').fill('250');
      await zonesSection.getByRole('button', { name: 'Create zone' }).click();
      await zonesSection.getByText('Temp work zone').waitFor();
      const tempDelete = zonesSection
        .locator('li', { hasText: 'Temp work zone' })
        .getByRole('button', { name: 'Delete' });
      // The confirmation takes keyboard focus and Cancel hands it back to the row's Delete button (#348).
      await tempDelete.click();
      const cancel = zonesSection.getByRole('alertdialog').getByRole('button', { name: 'Cancel' });
      await cancel.waitFor();
      expect(await cancel.evaluate((button) => button === document.activeElement)).toBe(true);
      await owner.page.keyboard.press('Enter');
      await zonesSection.getByRole('alertdialog').waitFor({ state: 'detached' });
      expect(await tempDelete.evaluate((button) => button === document.activeElement)).toBe(true);
      await tempDelete.click();
      // Deleting asks first (#343): only the confirm button sends the DELETE.
      await zonesSection.getByRole('button', { name: 'Delete zone' }).click();
      await zonesSection.getByRole('status').filter({ hasText: 'Privacy zone removed.' }).waitFor();
      expect(await zonesSection.getByText('Temp work zone').count()).toBe(0);

      await owner.page.reload();
      await zonesSection.getByText(HOME_ZONE.updatedLabel).waitFor();
      await zonesSection.getByText('600 m radius').waitFor();

      // The signed-in overviews use the same redaction without creating a share.
      for (const [path, width] of [
        ['/endurance', 1280],
        ['/', 393],
      ] as const) {
        await owner.page.setViewportSize({ width, height: 852 });
        await owner.page.goto(origin + path);
        const row = owner.page.getByRole('link', { name: /Morning fjord intervals/ }).first();
        await row.scrollIntoViewIfNeeded();
        const thumbnail = owner.page.getByTestId('activity-route-thumbnail');
        await thumbnail.waitFor({ timeout: 15000 });
        expect(await thumbnail.getAttribute('data-segment-count')).toBe('2');
        await expect
          .poll(() => thumbnail.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 15000 })
          .toBe('ready');
        expect(await thumbnail.locator('.maplibregl-ctrl-zoom-in').count()).toBe(0);
        expect(await owner.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await owner.page.setViewportSize({ width: 1280, height: 900 });

      // 2. Open Share panel on `/endurance/$activityId`, verify defaults, enable route & verify preview tile bounds.
      await owner.page.goto(`${origin}/endurance/${activityId}`);
      await owner.page.getByRole('heading', { level: 1, name: 'Morning fjord intervals' }).waitFor();
      // Let the owner's own activity detail map finish loading before clearing tileProxy logs for the preview check.
      await expect
        .poll(() => owner.page.locator('[data-map-status]').first().getAttribute('data-map-status'), {
          timeout: 15_000,
        })
        .toMatch(/^(ready|fallback)$/);
      await owner.page.waitForLoadState('networkidle');

      await owner.page.getByRole('button', { name: 'Share' }).click();
      const sharePanel = owner.page.getByRole('region', { name: 'Share activity' });
      const routeToggle = sharePanel.getByRole('checkbox', { name: /Include GPS route/ });
      const hrToggle = sharePanel.getByRole('checkbox', { name: /Include heart rate/ });
      expect(await routeToggle.isChecked()).toBe(false);
      expect(await hrToggle.isChecked()).toBe(false);
      await sharePanel.getByText('Route hidden by default').waitFor();

      // Clear tile proxy records right before enabling the redacted route preview.
      tileProxy.clear();
      await routeToggle.check();

      const previewMap = sharePanel.locator('[data-testid="share-preview-map"]');
      await previewMap.waitFor({ timeout: 15_000 });
      expect(await previewMap.getAttribute('data-segment-count')).toBe('2');
      await expect
        .poll(() => previewMap.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 15_000 })
        .toBe('ready');
      await owner.page.waitForLoadState('networkidle');

      // Browser network tile check #1 (Share Preview): tiles WERE requested, carried no Referer, and ZERO overlap Home.
      const activeHomeZone = {
        centerLat: HOME_ZONE.centerLat,
        centerLng: HOME_ZONE.centerLng,
        radiusM: HOME_ZONE.updatedRadiusM,
      };
      const previewTiles = parseTileRequests(tileProxy.requests);
      expect(previewTiles.length).toBeGreaterThan(0);
      expect(tileProxy.requests.filter((r) => 'referer' in r.headers)).toEqual([]);
      const previewOverlaps = previewTiles.filter((tile) => tileOverlapsPrivacyZone(tile, activeHomeZone));
      expect(previewOverlaps, 'Share preview must never request tiles overlapping a privacy zone').toEqual([]);

      // Publish share (with route ON, HR OFF).
      await sharePanel.getByRole('button', { name: 'Create share link' }).click();
      await sharePanel.getByRole('status').filter({ hasText: 'Share link created.' }).waitFor();
      const shareUrlValue = await sharePanel.getByLabel('Public share link').inputValue();
      const shareUrl = new URL(shareUrlValue);
      expect(shareUrl.pathname).toMatch(/^\/s\/[A-Za-z0-9_-]{32,128}$/);

      // 3. Open `/s/$token` in a brand-new unauthenticated browser context.
      tileProxy.clear();
      const guestContext = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 900 } });
      const guestPage = await guestContext.newPage();
      const guestErrors: string[] = [];
      guestPage.on('pageerror', (error) => guestErrors.push(error.message));
      const guestRequests: string[] = [];
      guestPage.on('request', (req) => guestRequests.push(req.url()));

      const publicRes = await guestPage.goto(shareUrl.href);
      expect(publicRes?.status()).toBe(200);
      expect(publicRes?.headers()['cache-control']).toBe('no-store');
      expect(publicRes?.headers()['pragma']).toBe('no-cache');
      expect(publicRes?.headers()['referrer-policy']).toBe('no-referrer');
      expect(publicRes?.headers()['x-robots-tag']).toBe('noindex, nofollow');

      await guestPage.getByRole('heading', { level: 1, name: 'Morning fjord intervals' }).waitFor();
      const publicMap = guestPage.locator('[data-testid="public-share-map"]');
      await publicMap.waitFor({ timeout: 15_000 });
      expect(await publicMap.getAttribute('data-segment-count')).toBe('2');
      await expect
        .poll(() => publicMap.locator('[data-map-status]').getAttribute('data-map-status'), { timeout: 15_000 })
        .toBe('ready');
      await guestPage.waitForLoadState('networkidle');

      // Browser network tile check #2 (`/s/$token`): first-party only, zero Referer, ZERO tiles overlap Home zone.
      const allowedOrigins = new Set([origin, tileProxy.origin]);
      const thirdParty = guestRequests.filter((url) => {
        if (url.startsWith('blob:') || url.startsWith('data:')) return false;
        return !allowedOrigins.has(new URL(url).origin);
      });
      expect(thirdParty).toEqual([]);
      const publicTiles = parseTileRequests(tileProxy.requests);
      expect(publicTiles.length).toBeGreaterThan(0);
      expect(tileProxy.requests.filter((r) => 'referer' in r.headers)).toEqual([]);
      const publicOverlaps = publicTiles.filter((tile) => tileOverlapsPrivacyZone(tile, activeHomeZone));
      expect(publicOverlaps, 'Public share page must never request tiles overlapping a privacy zone').toEqual([]);

      // Verify strictly allowlisted fields (no private notes, device info, RPE, user email, or HR while HR is off).
      const publicText = await guestPage.locator('body').textContent();
      expect(publicText).toContain('Morning fjord intervals');
      expect(publicText).toContain('Two fast park blocks along the ridge.');
      expect(publicText).toContain('3.1 km');
      expect(publicText).toContain('14:30');
      expect(publicText).toContain('Heart rate data is hidden in this share.');
      expect(publicText).not.toContain('SUPER_SECRET_PRIVATE_NOTE_NEVER_SHARED');
      expect(publicText).not.toContain('SECRET_DEVICE_SERIAL_999');
      expect(publicText).not.toContain(user.email);
      expect(publicText).not.toContain('161 bpm');
      expect(publicText).not.toContain('Max 179 bpm');
      expect(publicText).not.toContain('RPE');

      // Verify 320 px responsive reflow in light and dark modes on `/s/$token`.
      await guestPage.setViewportSize({ width: 320, height: 640 });
      expect(await guestPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await guestPage.emulateMedia({ colorScheme: 'dark' });
      expect(await guestPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await guestPage.emulateMedia({ colorScheme: 'light' });
      await guestPage.setViewportSize({ width: 1280, height: 900 });

      // 4. Enable HR opt-in on owner page and verify HR appears on `/s/$token`.
      await hrToggle.check();
      await sharePanel.getByRole('button', { name: 'Update share settings' }).click();
      await sharePanel.getByRole('status').filter({ hasText: 'Share settings updated.' }).waitFor();

      await guestPage.reload();
      const withHrText = await guestPage.locator('main').textContent();
      expect(withHrText).toContain('161 bpm');
      expect(withHrText).toContain('Max 179 bpm');

      // 5. Withdraw health_data consent: the share answers 404 at once, and the owner's detail page (with the share
      // panel) isn't read any more (#351); it shows the consent hint instead (#516). A new grant brings both back.
      await call(user, 'PUT', '/me/consents/health_data', { granted: false, source: 'web' });
      expect((await guestPage.goto(shareUrl.href))?.status()).toBe(404);
      await owner.page.reload();
      await owner.page
        .getByText('Health data processing is off, so this activity is hidden.', { exact: false })
        .waitFor();
      await call(user, 'PUT', '/me/consents/health_data', {
        granted: true,
        consentVersion: consentVersions.health_data,
        source: 'web',
      });
      expect((await guestPage.goto(shareUrl.href))?.status()).toBe(200);
      await owner.page.reload();
      await owner.page.getByRole('button', { name: /Share/ }).click();
      const panel = owner.page.getByRole('region', { name: 'Share activity' });
      const revokeBtn = panel.getByRole('button', { name: 'Revoke link' });
      await revokeBtn.waitFor();

      // Revoke immediately and verify `/s/$token` immediately returns HTTP 404 + `Cache-Control: no-store`.
      await revokeBtn.click();
      await panel.getByRole('status').filter({ hasText: 'Share link revoked.' }).waitFor();

      const revokedRes = await guestPage.goto(shareUrl.href);
      expect(revokedRes?.status()).toBe(404);
      expect(revokedRes?.headers()['cache-control']).toBe('no-store');
      expect(revokedRes?.headers()['pragma']).toBe('no-cache');
      expect(revokedRes?.headers()['referrer-policy']).toBe('no-referrer');
      expect(revokedRes?.headers()['x-robots-tag']).toBe('noindex, nofollow');
      await guestPage.getByRole('heading', { level: 1, name: 'Shared activity unavailable' }).waitFor();

      expect(owner.errors).toEqual([]);
      expect(guestErrors).toEqual([]);
      await guestContext.close();
      await owner.close();
    }, 90_000);

    it('keeps share controls disabled until the share state loads and gates route publishing on the preview', async () => {
      const user = await newUser();
      const activityId = await seedShareableActivity(user, 'Gated share run');
      const owner = await openSignedIn(user);

      // Fail the share-state lookup (the GET whose answer carries `not_shared`) and control the preview POST.
      let failLookup = true;
      let previewMode: 'pass' | 'fail' | 'hold' = 'pass';
      let previewGate: Promise<void> | undefined;
      await owner.page.route('**/_serverFn/**', async (route) => {
        const req = route.request();
        if (req.method() === 'GET') {
          // Chromium adds `Sec-Fetch-Site` only after interception, so a bare `route.fetch()` replay lacks it and Start's
          // CSRF middleware answers every replayed server-function call with 403. Send what the browser would send.
          const response = await route.fetch({ headers: { ...req.headers(), 'sec-fetch-site': 'same-origin' } });
          if (failLookup && (await response.text()).includes('not_shared')) {
            return route.fulfill({ status: 500, body: 'unavailable' });
          }
          return route.fulfill({ response });
        }
        if (previewMode === 'fail') return route.fulfill({ status: 500, body: 'unavailable' });
        if (previewMode === 'hold') await previewGate;
        return route.continue();
      });

      await owner.page.goto(`${origin}/endurance/${activityId}`);
      await owner.page.getByRole('heading', { level: 1, name: 'Gated share run' }).waitFor();
      await owner.page.getByRole('button', { name: 'Share' }).click();
      const sharePanel = owner.page.getByRole('region', { name: 'Share activity' });

      // A failed lookup shows an error with retry, never the "create" draft.
      const lookupAlert = sharePanel.getByRole('alert').filter({ hasText: 'Could not load the share status.' });
      await lookupAlert.waitFor({ timeout: 20_000 });
      expect(await sharePanel.getByRole('button', { name: 'Create share link' }).count()).toBe(0);
      expect(await sharePanel.getByRole('checkbox').count()).toBe(0);
      failLookup = false;
      await lookupAlert.getByRole('button', { name: 'Try again' }).click();
      const createButton = sharePanel.getByRole('button', { name: 'Create share link' });
      await expect.poll(() => createButton.isEnabled(), { timeout: 15_000 }).toBe(true);

      // A failed preview blocks publishing the route and offers a retry.
      previewMode = 'fail';
      const routeToggle = sharePanel.getByRole('checkbox', { name: /Include GPS route/ });
      await routeToggle.check();
      const previewAlert = sharePanel.getByRole('alert').filter({ hasText: 'Could not load the route preview.' });
      await previewAlert.waitFor();
      expect(await createButton.isDisabled()).toBe(true);

      // A pending preview keeps publishing blocked until the redacted route has loaded.
      let releasePreview = () => {};
      previewGate = new Promise<void>((resolve) => (releasePreview = resolve));
      previewMode = 'hold';
      await previewAlert.getByRole('button', { name: 'Try again' }).click();
      await sharePanel.getByRole('status').filter({ hasText: 'Loading redacted route preview' }).waitFor();
      expect(await createButton.isDisabled()).toBe(true);
      previewMode = 'pass';
      releasePreview();
      await sharePanel.locator('[data-testid="share-preview-map"]').waitFor({ timeout: 15_000 });
      await expect.poll(() => createButton.isEnabled()).toBe(true);

      // Route-off saves never wait for a preview.
      previewMode = 'fail';
      await routeToggle.uncheck();
      expect(await createButton.isEnabled()).toBe(true);
      await owner.page.unroute('**/_serverFn/**');

      expect(owner.errors).toEqual([]);
      await owner.close();
    }, 60_000);

    it('makes zero map or tile requests on /s/$token when route is hidden by default', async () => {
      const user = await newUser();
      const activityId = await seedShareableActivity(user, 'Route-hidden public run');
      const owner = await openSignedIn(user);

      await owner.page.goto(`${origin}/endurance/${activityId}`);
      await owner.page.getByRole('button', { name: 'Share' }).click();
      const sharePanel = owner.page.getByRole('region', { name: 'Share activity' });
      // Publish immediately with defaults (route OFF, HR OFF).
      await sharePanel.getByRole('button', { name: 'Create share link' }).click();
      await sharePanel.getByRole('status').filter({ hasText: 'Share link created.' }).waitFor();
      const shareUrl = await sharePanel.getByLabel('Public share link').inputValue();

      tileProxy.clear();
      const guestContext = await browser.newContext({ locale: 'en-US' });
      const guestPage = await guestContext.newPage();
      const res = await guestPage.goto(shareUrl);
      expect(res?.status()).toBe(200);
      expect(res?.headers()['cache-control']).toBe('no-store');
      await guestPage.getByText('Route map hidden').waitFor();
      await guestPage.waitForLoadState('networkidle');

      // Zero map style or tile requests when route is not shared.
      expect(tileProxy.requests).toEqual([]);
      expect(await guestPage.locator('[data-testid="public-share-map"]').count()).toBe(0);

      await guestContext.close();
      await owner.close();
    }, 60_000);
  },
);
