// Smoke test of the production build in Chromium (`vite preview` serves dist/). The API is deliberately unreachable,
// so /status must render "down" instead of failing.
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPreview } from './preview';

let origin = '';
let stopPreview = () => {};
let browser: Browser;

beforeAll(async () => {
  // Port 9 (discard) refuses connections: the API is down.
  ({ origin, stop: stopPreview } = await startPreview({ ENDUVA_API_URL: 'http://127.0.0.1:9' }));
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  stopPreview();
});

/** A page whose uncaught errors (hydration errors included) fail the test. */
async function open(options: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({ locale: 'en-US', ...options });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) errors.push(msg.text());
  });
  return { page, errors, close: () => context.close() };
}

const lang = (page: Page) => page.locator('html').getAttribute('lang');
const heading = (page: Page) => page.locator('h1').textContent();

describe('web app shell', () => {
  it('switches the language and keeps it across reloads', async () => {
    const { page, errors, close } = await open();
    await page.goto(origin);
    expect(await lang(page)).toBe('en');
    expect(await heading(page)).toBe('Welcome to Enduva');

    await page.waitForLoadState('networkidle');
    const english = page.getByRole('button', { name: 'English' });
    const german = page.getByRole('button', { name: 'Deutsch' });
    expect(await english.getAttribute('aria-pressed')).toBe('true');
    await english.click();
    expect(await english.isEnabled()).toBe(true);
    expect(await german.isEnabled()).toBe(true);
    expect(await lang(page)).toBe('en');

    await Promise.all([page.waitForEvent('load'), german.click()]);
    expect(await lang(page)).toBe('de');
    expect(await heading(page)).toBe('Willkommen bei Enduva');
    expect(await page.getByRole('button', { name: 'Deutsch' }).getAttribute('aria-pressed')).toBe('true');

    await page.reload();
    expect(await heading(page)).toBe('Willkommen bei Enduva');
    const cookie = (await page.context().cookies()).find((c) => c.name === 'enduva-locale');
    expect(cookie).toMatchObject({ value: 'de', sameSite: 'Lax' });
    expect(errors).toEqual([]);
    await close();
  });

  it('navigates to the status page in the browser', async () => {
    const { page, errors, close } = await open();
    await page.goto(origin);
    // Hydrated, so the router handles the click.
    await page.waitForLoadState('networkidle');
    // A full page load would drop this marker and request a new document; the client router does neither.
    await page.evaluate(() => Object.assign(window, { enduvaMarker: true }));
    const documents: string[] = [];
    page.on('request', (req) => {
      if (req.isNavigationRequest()) documents.push(req.url());
    });
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Status' }).click();
    // The loader calls the server function, then the page renders.
    await page.getByRole('heading', { name: 'Service status' }).waitFor();
    expect(page.url()).toBe(`${origin}/status`);
    expect(await page.evaluate(() => 'enduvaMarker' in window)).toBe(true);
    expect(documents).toEqual([]);
    expect(await page.locator('#status-api').getAttribute('data-state')).toBe('down');
    expect(await page.getByRole('link', { name: 'Status' }).getAttribute('aria-current')).toBe('page');
    expect(await page.getByRole('link', { name: 'Home', exact: true }).getAttribute('aria-current')).toBeNull();
    // Signed out on a desktop, the header links the in-app About as the phone menu does (#596).
    const about = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'About & data sources' });
    expect(await about.getAttribute('href')).toBe('/about');
    // …and the help pages on the public site, in the page's language (5.5).
    const help = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Help' });
    expect(await help.getAttribute('href')).toBe('https://enduva.de/en/help/');
    expect(errors).toEqual([]);
    await close();
  });

  it('shows the in-app About with the legal pages and the attributions (G1.2)', async () => {
    const { page, errors, close } = await open({ locale: 'de-DE' });
    await page.goto(`${origin}/about`);
    expect(await heading(page)).toBe('Über Enduva');
    // A local build has no commit to show.
    expect(await page.locator('#about-build').textContent()).toBe('Entwicklungsversion');
    for (const [name, path] of [
      ['Datenschutzerklärung', 'privacy'],
      ['Impressum', 'imprint'],
      ['Nutzungsbedingungen', 'terms'],
      ['KI- und Medizin-Hinweis', 'disclaimer'],
      ['Datenquellen und Lizenzen', 'data-sources'],
    ] as const) {
      expect(await page.getByRole('link', { name, exact: true }).getAttribute('href')).toBe(
        `https://enduva.de/de/${path}/`,
      );
    }
    const text = (await page.locator('main').textContent()) ?? '';
    expect(text).toContain('Bundeslebensmittelschlüssel (BLS) 4.0');
    expect(text).toContain('© Open Food Facts contributors');
    expect(text).toContain('© OpenMapTiles © OpenStreetMap contributors');
    expect(errors).toEqual([]);
    await close();
  });

  it('hydrates in the locale the server chose, whatever the browser prefers', async () => {
    // The request says German (Accept-Language from the context locale), the browser's own preference is English.
    const { page, errors, close } = await open({ locale: 'de-DE' });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
      Object.defineProperty(navigator, 'language', { get: () => 'en-US' });
    });
    await page.goto(origin);
    await page.waitForLoadState('networkidle');
    expect(await lang(page)).toBe('de');
    expect(await heading(page)).toBe('Willkommen bei Enduva');
    expect(errors).toEqual([]);
    await close();
  });

  it('answers unknown URLs with the localized 404 page', async () => {
    const { page, close } = await open({ locale: 'de-DE' });
    const res = await page.goto(`${origin}/no-such-page`);
    expect(res?.status()).toBe(404);
    expect(await heading(page)).toBe('Seite nicht gefunden');
    await close();
  });

  it('opens the phone menu, closes it on Escape, backdrop and navigation and returns focus', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 844 } });
    await page.goto(origin);
    await page.waitForLoadState('networkidle');
    const menu = page.getByRole('button', { name: 'Open menu' });
    // Below `lg` the desktop navigation is hidden: the menu is the only way in.
    expect(await page.getByRole('navigation', { name: 'Main' }).count()).toBe(0);
    const sheet = page.locator(`dialog[id="${(await menu.getAttribute('aria-controls')) ?? ''}"]`);

    const focusedInSheet = () => sheet.evaluate((el) => el.contains(document.activeElement));
    const focusedOnMenu = () => menu.evaluate((el) => el === document.activeElement);

    await menu.click();
    await page.getByRole('dialog', { name: 'Menu' }).waitFor();
    expect(await menu.getAttribute('aria-expanded')).toBe('true');
    expect(await focusedInSheet()).toBe(true);
    // The in-app "About" (G1.2), also signed out.
    expect(await sheet.getByRole('link', { name: 'About & data sources' }).getAttribute('href')).toBe('/about');
    expect(await sheet.getByRole('link', { name: 'Help', exact: true }).getAttribute('href')).toBe(
      'https://enduva.de/en/help/',
    );
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    await expect.poll(() => menu.getAttribute('aria-expanded')).toBe('false');
    expect(await focusedOnMenu()).toBe(true);
    // Closed, the sheet keeps no contents, so its links and the email never repeat the page's in the DOM.
    expect(await sheet.locator('a, button').count()).toBe(0);

    // A click beside the sheet lands on the backdrop.
    await menu.click();
    await sheet.waitFor();
    await page.mouse.click(370, 400);
    await sheet.waitFor({ state: 'hidden' });
    expect(await focusedOnMenu()).toBe(true);

    await menu.click();
    await sheet.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Status' }).click();
    await page.getByRole('heading', { name: 'Service status' }).waitFor();
    await sheet.waitFor({ state: 'hidden' });
    expect(page.url()).toBe(`${origin}/status`);

    // A link to the page already shown changes no URL, but still closes the sheet.
    await menu.click();
    const current = sheet.getByRole('link', { name: 'Status' });
    expect(await current.getAttribute('aria-current')).toBe('page');
    await current.click();
    await sheet.waitFor({ state: 'hidden' });
    expect(errors).toEqual([]);
    await close();
  });

  it('closes the phone menu when the window widens to the desktop layout', async () => {
    const { page, errors, close } = await open({ viewport: { width: 390, height: 844 } });
    await page.goto(origin);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('dialog', { name: 'Menu' }).waitFor();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('dialog', { name: 'Menu' }).waitFor({ state: 'hidden' });
    // The desktop shell is no longer inert: its navigation takes a click.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Status' }).click();
    await page.getByRole('heading', { name: 'Service status' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  // WCAG 1.4.10 Reflow: no horizontal scrolling at 320 CSS px.
  it.each(['light', 'dark'] as const)('reflows at 320 CSS px (%s)', async (colorScheme) => {
    const { page, close } = await open({ locale: 'de-DE', colorScheme, viewport: { width: 320, height: 640 } });
    for (const path of ['/', '/status', '/no-such-page']) {
      await page.goto(origin + path);
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width, path).toBeLessThanOrEqual(320);
    }
    // The open menu fits as well: nothing in the sheet scrolls sideways.
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Menü öffnen' }).click();
    const sheet = page.getByRole('dialog', { name: 'Menü' });
    await sheet.waitFor();
    expect(
      await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= 320),
    ).toBe(true);
    await close();
  });
});
