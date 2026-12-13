// Sign-in end to end (0.9b): the production build in Chromium, the built API and the local Supabase stack, with
// confirmation and magic-link mails read from Mailpit. The Turnstile widget is Cloudflare's, with its test site key.
// CI starts the stack (e2e job); locally the suite is skipped without one.
import { randomUUID } from 'node:crypto';
import { type Browser, chromium, type Page, request, type Route } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localStack, mailedLink, newSession, startApi, TURNSTILE_TEST_TOKEN } from './local-stack';
import { startPreviewOnFreePort } from './preview';

const stack = localStack();
if (stack === undefined && process.env['CI'] === 'true') throw new Error('CI must run the local Supabase stack');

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
    // Cloudflare's always-passing test site key; the local stack verifies with the matching test secret.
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

/** A page whose uncaught errors fail the test. */
async function open() {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { page, errors, close: () => context.close() };
}

/** Waits for the Turnstile token, which enables the form's submit button. */
const submit = async (page: Page, name: string) => {
  const button = page.getByRole('button', { name, exact: true });
  await expect.poll(() => button.isEnabled(), { timeout: 20_000 }).toBe(true);
  await button.click();
};

/**
 * Opens the mailed link on this preview (the mail points at Auth's site URL) and types `typed` as the address it
 * was sent to. The page must answer with no-referrer and take the token out of its URL.
 */
const openMailedLink = async (page: Page, email: string, typed = email) => {
  const link = await mailedLink(stack!, email);
  expect(link.pathname).toBe('/auth/confirm');
  const res = await page.goto(`${origin}${link.pathname}${link.search}`);
  expect(res?.headers()['referrer-policy']).toBe('no-referrer');
  await expect.poll(() => page.url()).toBe(`${origin}/auth/confirm`);
  await page.getByRole('textbox', { name: 'Email' }).fill(typed);
  await submit(page, 'Continue');
  return link;
};

/** Reads the browser's active login and its effective session cookie. */
async function loginCookies(page: Page) {
  const cookies = await page.context().cookies();
  const login = cookies.find((c) => c.name === 'enduva-login');
  const [slot = '', loginId] = login?.value.split('.') ?? [];
  const initial = cookies.find((c) => c.name === `enduva-session-${slot}` && c.value.startsWith(`${loginId ?? ''}.`));
  const refresh = cookies.find((c) => c.name === `enduva-refresh-${loginId ?? ''}`);
  const ended = cookies.find((c) => c.name === `enduva-ended-${loginId ?? ''}`);
  const session = ended !== undefined || refresh?.value === 'dropped' ? undefined : (refresh ?? initial);
  return {
    login,
    loginId,
    session,
    tokens: session === initial ? initial?.value.slice((loginId?.length ?? 0) + 1) : session?.value,
    ended,
    all: cookies.filter((c) => /^enduva-(?:session-[ab]|(?:refresh|ended)-[A-Za-z0-9_-]{16}|login)$/.test(c.name)),
  };
}

describe.skipIf(stack === undefined)(`sign-in (local Supabase${stack ? '' : ': SKIPPED, not running'})`, () => {
  it('signs up, confirms by mail, edits the profile, signs out and back in', async () => {
    const { page, errors, close } = await open();
    const email = `e2e-${randomUUID()}@example.com`;
    const password = `pw-${randomUUID()}`;

    await page.goto(`${origin}/sign-up`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await submit(page, 'Create account');
    await page.getByRole('status').filter({ hasText: "you'll get an email with a link to confirm it" }).waitFor();
    const pending = page.getByRole('heading', { level: 1, name: 'Email confirmation pending' });
    await expect.poll(() => pending.evaluate((element) => element === document.activeElement)).toBe(true);

    await openMailedLink(page, email);
    await skipOnboarding(page);
    await page.getByRole('heading', { name: 'Account, privacy & export' }).waitFor();
    expect(await page.getByText(email).isVisible()).toBe(true);

    // The login and session cookies are HttpOnly and Lax, and the tokens are nowhere in the page.
    const { loginId, tokens, all } = await loginCookies(page);
    expect(tokens).toBeDefined();
    for (const cookie of all) expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    const [accessToken, refreshToken] = JSON.parse(Buffer.from(tokens!, 'base64url').toString()) as [string, string];
    const html = await page.content();
    expect(html).not.toContain(accessToken);
    expect(html).not.toContain(refreshToken);
    expect(await page.evaluate(() => document.cookie)).not.toMatch(/enduva-(session|login)/);
    expect(loginId).toMatch(/^[A-Za-z0-9_-]{16}$/);

    // Body data needs the health-data consent (task 0.13a), so the name stands in for every field.
    await page.getByLabel('Name').fill('Ada Runner');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
    await page.reload();
    expect(await page.getByLabel('Name').inputValue()).toBe('Ada Runner');

    // A confirmed sign-out goes home, and Auth ended the session: its access token no longer works at the API.
    const me = (token: string) => fetch(`${apiUrl}/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    expect((await me(accessToken)).status).toBe(200);
    await Promise.all([page.waitForURL(`${origin}/`), page.getByRole('button', { name: 'Sign out' }).click()]);
    // The login's session is gone and the marker names it as revoked; `enduva-login` is left to the next sign-in.
    const after = await loginCookies(page);
    expect(after.session).toBeUndefined();
    expect(after.ended?.value).toBe('revoked');
    expect((await me(accessToken)).status).toBe(401);
    await page.goto(`${origin}/profile`);
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fprofile`);

    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('wrong-password');
    await submit(page, 'Sign in');
    const failed = await page.getByRole('alert').textContent();
    expect(failed).toContain("That didn't work");

    await page.getByLabel('Password').fill(password);
    await submit(page, 'Sign in');
    await page.waitForURL(`${origin}/profile`);
    expect(await page.getByLabel('Name').inputValue()).toBe('Ada Runner');
    expect(errors).toEqual([]);
    await close();
  });

  it('answers the same for unknown emails, and signs in with a magic link', async () => {
    const { page, errors, close } = await open();
    const { email } = await newSession(stack!);
    await page.goto(`${origin}/sign-in`);

    await page.getByLabel('Email').fill(`nobody-${randomUUID()}@example.com`);
    await submit(page, 'Email me a sign-in link instead');
    const unknown = await page.getByRole('status').textContent();
    await page.getByLabel('Password').fill('any-password');
    await submit(page, 'Sign in');
    const unknownPassword = await page.getByRole('alert').textContent();

    await page.getByLabel('Email').fill(email);
    await submit(page, 'Sign in');
    expect(await page.getByRole('alert').textContent()).toBe(unknownPassword);
    await page.getByLabel('Password').fill('');
    await submit(page, 'Email me a sign-in link instead');
    await expect.poll(() => page.getByRole('status').textContent()).toBe(unknown);

    const link = await openMailedLink(page, email);
    await skipOnboarding(page);
    expect(await page.getByText(email).isVisible()).toBe(true);
    // The link is single use.
    await page.goto(`${origin}${link.pathname}${link.search}`);
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await submit(page, 'Continue');
    await page.getByRole('alert').filter({ hasText: 'invalid or has expired' }).waitFor();
    const expired = page.getByRole('heading', { level: 1, name: 'This link no longer works' });
    await expect.poll(() => expired.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
    await close();
  });
});

/** A new account lands on onboarding after the mailed link; skipping it marks it done and opens the profile. */
async function skipOnboarding(page: Page) {
  await page.waitForURL(`${origin}/onboarding`);
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await page.waitForURL(`${origin}/profile`);
}

type User = Awaited<ReturnType<typeof newSession>>;

/**
 * Holds the server-function POSTs of `page`: each is sent at once through a separate request context (so its
 * `Set-Cookie` doesn't reach the browser early), and its answer, cookies included, reaches the browser only on
 * `release()`. `sent` resolves once the first held request has its answer from the server.
 */
async function holdPosts(page: Page) {
  const upstream = await request.newContext();
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let markSent = () => {};
  const sent = new Promise<void>((resolve) => (markSent = resolve));
  await page.route('**/_serverFn/**', async (route: Route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const response = await upstream.fetch(req.url(), {
      method: 'POST',
      headers: await req.allHeaders(),
      data: req.postDataBuffer() ?? undefined,
      maxRedirects: 0,
    });
    markSent();
    await released;
    await route.fulfill({ response });
  });
  return { sent, release, dispose: () => upstream.dispose() };
}

const apiMe = (accessToken: string) =>
  fetch(`${apiUrl}/v1/me`, { headers: { authorization: `Bearer ${accessToken}` } });

const healthDataGranted = async (user: User) => {
  const res = await fetch(`${apiUrl}/v1/me/consents`, { headers: { authorization: `Bearer ${user.accessToken}` } });
  const { consents } = (await res.json()) as { consents: { purpose: string; granted: boolean }[] };
  return consents.find((consent) => consent.purpose === 'health_data')?.granted === true;
};

/** Names the user's profile through the API, as the profile page would. */
async function nameProfile(accessToken: string, displayName: string) {
  const etag = (await apiMe(accessToken)).headers.get('etag')!;
  const res = await fetch(`${apiUrl}/v1/me`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${accessToken}`, 'if-match': etag, 'content-type': 'application/json' },
    body: JSON.stringify({ displayName }),
  });
  expect(res.status).toBe(200);
}

/** Ends the session at Auth behind the page's back (signed out elsewhere); the access token stays unexpired. */
const revokeAtAuth = (user: User) =>
  fetch(`${stack!.authUrl}/auth/v1/logout?scope=local`, {
    method: 'POST',
    headers: { apikey: stack!.publishableKey, authorization: `Bearer ${user.accessToken}` },
  });
/**
 * The session signs out elsewhere, as a client does: through our API first (`POST /v1/me/sign-out`, refused at once),
 * then at Auth. A sign-out only at Auth reaches the API within its 30-second session cache (ADR-0010).
 */
const revokeSession = async (user: User) => {
  const res = await fetch(`${apiUrl}/v1/me/sign-out`, {
    method: 'POST',
    headers: { authorization: `Bearer ${user.accessToken}` },
  });
  expect(res.status).toBe(204);
  await revokeAtAuth(user);
};
const encodeSession = (user: User) =>
  Buffer.from(JSON.stringify([user.accessToken, user.refreshToken, user.expiresAt])).toString('base64url');

/** The cookies the web server sets when `user` signs in into `slot` (a fixed login ID per test user role). */
const sessionCookies = (user: User, loginId = 'E2Evictim0000000', slot: 'a' | 'b' = 'a') => [
  { name: 'enduva-login', value: `${slot}.${loginId}`, url: origin },
  { name: `enduva-session-${slot}`, value: `${loginId}.${encodeSession(user)}`, url: origin },
];
const cookieHeader = (user: User, loginId: string) =>
  sessionCookies(user, loginId)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');

describe.skipIf(stack === undefined)('captcha', () => {
  // Cloudflare's default test secret accepts any token; e2e/captcha-rejection.test.ts runs a separate pass with the
  // always-fail secret. Against the default stack: Auth refuses sign-in without a token (fails if captcha is off), and
  // the web server forwards the widget's token.
  it('is enforced by Auth: valid credentials without a token get captcha_failed', async () => {
    const { email, password } = await newSession(stack!);
    const res = await fetch(`${stack!.authUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: stack!.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error_code?: string }).error_code).toBe('captcha_failed');
  });

  it('forwards the token the widget produced', async () => {
    const { page, close } = await open();
    const bodies: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/_serverFn/') && req.method() === 'POST') bodies.push(req.postData() ?? '');
    });
    await page.goto(`${origin}/sign-in`);
    await page.getByLabel('Email').fill(`nobody-${randomUUID()}@example.com`);
    await page.getByLabel('Password').fill('any-password');
    await submit(page, 'Sign in');
    // The credentials error, so Auth accepted the token and judged the password: not a captcha rejection.
    await page.getByRole('alert').filter({ hasText: "That didn't work. Check your email and password." }).waitFor();
    expect(bodies.some((body) => body.includes('XXXX.DUMMY.TOKEN.XXXX'))).toBe(true);
    expect((await loginCookies(page)).all).toEqual([]);
    await close();
  });
});

describe.skipIf(stack === undefined)('account boundaries', () => {
  it("doesn't switch to the account of someone else's link", async () => {
    const { page, errors, close } = await open();
    const victim = await newSession(stack!);
    const other = await newSession(stack!);
    // The victim is signed in; a link to the other account arrives (a forwarded mail, an attacker's own link).
    await page.context().addCookies(sessionCookies(victim));
    const otp = await fetch(`${stack!.authUrl}/auth/v1/otp`, {
      method: 'POST',
      headers: { apikey: stack!.publishableKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        email: other.email,
        create_user: false,
        gotrue_meta_security: { captcha_token: TURNSTILE_TEST_TOKEN },
      }),
    });
    expect(otp.status).toBe(200);
    await openMailedLink(page, other.email, victim.email);
    await page.getByRole('alert').filter({ hasText: 'sent to a different address' }).waitFor();
    // Still the victim's login and nothing else.
    const { loginId, all } = await loginCookies(page);
    expect(loginId).toBe('E2Evictim0000000');
    expect(all).toHaveLength(2);
    expect(errors).toEqual([]);
    await close();
  });

  it('offers the account links and sign-out in the phone menu', async () => {
    const { page, errors, close } = await open();
    await page.setViewportSize({ width: 390, height: 844 });
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user));
    await page.goto(`${origin}/status`);
    await page.waitForLoadState('networkidle');
    const menu = page.getByRole('button', { name: 'Open menu' });
    const sheet = page.getByRole('dialog', { name: 'Menu' });
    await menu.click();
    await sheet.getByText(user.email).waitFor();
    for (const name of [
      'Today',
      'Endurance',
      'Strength',
      'Nutrition',
      'Week plan',
      'Account & privacy',
      'Status',
      'About & data sources',
    ])
      expect(await sheet.getByRole('link', { name, exact: true }).count(), name).toBe(1);
    await sheet.getByRole('link', { name: 'Account & privacy', exact: true }).click();
    await sheet.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Account, privacy & export' }).waitFor();

    await menu.click();
    await Promise.all([page.waitForURL(`${origin}/`), sheet.getByRole('button', { name: 'Sign out' }).click()]);
    await page.getByRole('heading', { name: 'Welcome to Enduva' }).waitFor();
    // Signed out: the phone header offers sign-in once (the welcome page has its own link).
    expect(await page.getByRole('banner').getByRole('link', { name: 'Sign in' }).count()).toBe(1);
    expect(errors).toEqual([]);
    await close();
  });

  it('goes to sign-in, and stays there, when the API refuses the session during navigation', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user));
    await page.goto(origin);
    await page.waitForLoadState('networkidle');
    // Signed out elsewhere: the token is still unexpired, but its session is gone.
    await revokeSession(user);
    await page.getByRole('link', { name: 'Account & privacy' }).click();
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fprofile`);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(page.url()).toBe(`${origin}/sign-in?redirect=%2Fprofile`);
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(stack === undefined)('two tabs, one browser', () => {
  it('a sign-out answered after another tab signed in leaves the new login alone', async () => {
    const { page: tab1, errors, close } = await open();
    const tab2 = await tab1.context().newPage();
    const [a, b] = await Promise.all([newSession(stack!), newSession(stack!)]);
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(origin);
    await tab1.waitForLoadState('networkidle');
    // Tab 1's sign-out reaches the server now, its answer (and its cookies) only after tab 2 signed in as B.
    const held = await holdPosts(tab1);
    const reloaded = tab1.waitForEvent('load');
    await tab1.getByRole('button', { name: 'Sign out' }).click();
    await held.sent;
    expect((await apiMe(a.accessToken)).status).toBe(401);
    // The browser hasn't seen the sign-out's cookies yet: A is still fully in place.
    const before = await loginCookies(tab1);
    expect(before.loginId).toBe('E2EloginA0000000');
    expect(before.session).toBeDefined();
    await tab2.context().addCookies(sessionCookies(b, 'E2EloginB0000000', 'b'));
    held.release();
    await reloaded;
    await held.dispose();
    expect((await loginCookies(tab2)).loginId).toBe('E2EloginB0000000');
    await tab2.goto(`${origin}/profile`);
    await tab2.getByText(b.email).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it.each(['a', 'b'] as const)('keeps a newer local sign-out in slot %s after older answers arrive', async (slot) => {
    const { page: tab1, errors, close } = await open();
    const tab2 = await tab1.context().newPage();
    const [a, b] = await Promise.all([newSession(stack!), newSession(stack!)]);
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(origin);
    await tab1.waitForLoadState('networkidle');
    // A's sign-out reaches the server; its answer is held.
    const held = await holdPosts(tab1);
    await tab1.getByRole('button', { name: 'Sign out' }).click();
    await held.sent;
    // Install B in the other slot or simulate a switch through it followed by reuse of slot a.
    const loginB = 'E2EloginB0000000';
    await tab2.context().addCookies(sessionCookies(b, loginB, slot));
    // Auth already lost B's session, so its sign-out is local-only and its tokens are still unexpired.
    await revokeAtAuth(b);
    await tab2.goto(origin);
    await tab2.waitForLoadState('networkidle');
    // Hold the page load that follows B's sign-out, so nothing cleans up before A's answer lands.
    let releaseLoad = () => {};
    const loadReleased = new Promise<void>((resolve) => (releaseLoad = resolve));
    let markLoading = () => {};
    const loading = new Promise<void>((resolve) => (markLoading = resolve));
    await tab2.route('**/*', async (route) => {
      if (!route.request().isNavigationRequest()) return route.continue();
      markLoading();
      await loadReleased;
      await route.continue();
    });
    await tab2.getByRole('button', { name: 'Sign out' }).click();
    await loading;
    // Let A's sign-out answer land before a late refresh of B and B's next request.
    const reloaded = tab1.waitForEvent('load');
    held.release();
    await reloaded;
    await held.dispose();
    await tab2.context().addCookies([{ name: `enduva-refresh-${loginB}`, value: encodeSession(b), url: origin }]);
    expect((await loginCookies(tab2)).ended?.value).toBe('local');
    releaseLoad();
    await tab2.waitForLoadState('load');
    await tab2.unroute('**/*');
    await tab2.goto(origin);
    await tab2.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Sign in' }).waitFor();
    expect(await tab2.getByText(b.email).count()).toBe(0);
    expect((await loginCookies(tab2)).session).toBeUndefined();
    expect((await tab2.context().cookies()).some((cookie) => cookie.name === `enduva-refresh-${loginB}`)).toBe(false);
    expect(errors).toEqual([]);
    await close();
  });

  it('never saves to another account than the page shows', async () => {
    const { page: tab1, errors, close } = await open();
    const [a, b] = await Promise.all([newSession(stack!), newSession(stack!)]);
    await Promise.all([nameProfile(a.accessToken, 'Alpha'), nameProfile(b.accessToken, 'Bravo')]);
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(`${origin}/profile`);
    await tab1.getByText(a.email).waitFor();
    // Another tab signs in as B (the cookies a sign-in sets); tab 1 still shows A's form.
    await tab1.context().addCookies(sessionCookies(b, 'E2EloginB0000000', 'b'));
    await tab1.getByLabel('Name').fill('Changed');
    const reloaded = tab1.waitForEvent('load');
    await tab1.getByRole('button', { name: 'Save' }).click();
    await reloaded;
    // Nothing was written, and the page now shows B: its email and its own data.
    await tab1.getByText(b.email).waitFor();
    expect(await tab1.getByLabel('Name').inputValue()).toBe('Bravo');
    const name = async (user: User) =>
      ((await (await apiMe(user.accessToken)).json()) as { displayName: string }).displayName;
    expect(await name(a)).toBe('Alpha');
    expect(await name(b)).toBe('Bravo');
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(stack === undefined)('late answers after an account switch', () => {
  it('drops a save answer for A once the tab shows B', async () => {
    const { page: tab1, errors, close } = await open();
    const [a, b] = await Promise.all([newSession(stack!), newSession(stack!)]);
    await Promise.all([nameProfile(a.accessToken, 'Alpha'), nameProfile(b.accessToken, 'Bravo')]);
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(`${origin}/profile`);
    await tab1.getByText(a.email).waitFor();
    // Keep the form mounted and refetch as B while A's save is still pending.
    const held = await holdPosts(tab1);
    await tab1.getByLabel('Name').fill('Alpha 2');
    const save = tab1.getByRole('button', { name: 'Save' });
    await save.click();
    await held.sent;
    await tab1.context().addCookies(sessionCookies(b, 'E2EloginB0000000', 'b'));
    await tab1.getByRole('link', { name: 'Account & privacy' }).click();
    await tab1.getByText(b.email).waitFor();
    expect(await tab1.getByLabel('Name').inputValue()).toBe('Bravo');
    expect(await save.isDisabled()).toBe(true);
    held.release();
    // The form enables Save only after it has handled the server reply.
    await expect.poll(() => save.isEnabled()).toBe(true);
    expect(await tab1.getByText(a.email).count()).toBe(0);
    expect(await tab1.getByLabel('Name').inputValue()).toBe('Bravo');
    expect(await tab1.getByRole('status').filter({ hasText: 'Saved.' }).count()).toBe(0);
    // A's save itself went through, for A.
    const name = async (user: User) =>
      ((await (await apiMe(user.accessToken)).json()) as { displayName: string }).displayName;
    expect(await name(a)).toBe('Alpha 2');
    expect(await name(b)).toBe('Bravo');
    await held.dispose();
    expect(errors).toEqual([]);
    await close();
  });

  it("drops a consent answer for A once the tab shows B, and never grants from A's page for B", async () => {
    const { page: tab1, errors, close } = await open();
    const [a, b] = await Promise.all([newSession(stack!), newSession(stack!)]);
    const health = () => tab1.getByRole('region', { name: 'Processing of your health data' });
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(`${origin}/profile`);
    await tab1.getByText(a.email).waitFor();
    // A's grant reaches the server; its answer is held while the tab moves on to B.
    const held = await holdPosts(tab1);
    await health().getByRole('button', { name: 'I agree' }).click();
    await held.sent;
    await tab1.context().addCookies(sessionCookies(b, 'E2EloginB0000000', 'b'));
    await tab1.getByRole('navigation', { name: 'App' }).getByRole('link', { name: 'Today' }).click();
    await tab1.getByRole('link', { name: 'Account & privacy' }).click();
    await tab1.getByText(b.email).waitFor();
    held.release();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await tab1.unrouteAll({ behavior: 'wait' });
    await held.dispose();
    expect(await health().getByText('Not given').isVisible()).toBe(true);
    expect(await healthDataGranted(a)).toBe(true);
    expect(await healthDataGranted(b)).toBe(false);

    // A's page, then another tab signs in as B: withdrawing on the stale page changes nobody's consent.
    await tab1.context().addCookies(sessionCookies(a, 'E2EloginA0000000'));
    await tab1.goto(`${origin}/profile`);
    await tab1.getByText(a.email).waitFor();
    await tab1.context().addCookies(sessionCookies(b, 'E2EloginB0000000', 'b'));
    const reloaded = tab1.waitForEvent('load');
    await health().getByRole('button', { name: 'Withdraw consent' }).click();
    await reloaded;
    await tab1.getByText(b.email).waitFor();
    // Nothing changed for either account.
    expect(await healthDataGranted(a)).toBe(true);
    expect(await healthDataGranted(b)).toBe(false);
    expect(errors).toEqual([]);
    await close();
  });

  it('shows the local-only sign-out notice on home even while signed in', async () => {
    const { page, close } = await open();
    await page.context().addCookies(sessionCookies(await newSession(stack!)));
    await page.goto(`${origin}/?signedOut=local`);
    expect(page.url()).toBe(`${origin}/?signedOut=local`);
    await page.getByRole('status').filter({ hasText: 'The session may still be active there.' }).waitFor();
    await close();
  });
});

describe.skipIf(stack === undefined)('session loss and failures', () => {
  it('re-checks the session when coming back to a profile it already loaded', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user));
    await page.goto(`${origin}/profile`);
    await page.getByText(user.email).waitFor();
    await page.getByRole('navigation', { name: 'App' }).getByRole('link', { name: 'Today' }).click();
    await page.waitForURL(`${origin}/`);
    await revokeSession(user);
    await page.getByRole('link', { name: 'Account & privacy' }).click();
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fprofile`);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    expect(errors).toEqual([]);
    await close();
  });

  it('says so when the sign-out request fails, and signs out on a retry', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user));
    await page.goto(origin);
    await page.waitForLoadState('networkidle');
    await page.route('**/_serverFn/**', (route) =>
      route.request().method() === 'POST' ? route.abort() : route.continue(),
    );
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('alert').filter({ hasText: "Signing out didn't work" }).waitFor();
    expect(page.url()).toBe(`${origin}/`);
    expect((await loginCookies(page)).session).toBeDefined();
    await page.unroute('**/_serverFn/**');
    const reloaded = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await reloaded;
    expect((await loginCookies(page)).session).toBeUndefined();
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(stack === undefined)('auth pages', () => {
  // WCAG 1.4.10 Reflow, in German (the longer words): no horizontal scrolling at 320 CSS px.
  it.each(['light', 'dark'] as const)('reflow at 320 CSS px (%s)', async (colorScheme) => {
    const context = await browser.newContext({ locale: 'de-DE', colorScheme, viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    for (const path of ['/sign-in', '/sign-up', '/auth/confirm?token_hash=x']) {
      await page.goto(origin + path);
      if (path === '/sign-in' || path === '/sign-up') {
        await expect
          .poll(() => page.locator('button[type="submit"]').first().isEnabled(), { timeout: 20_000 })
          .toBe(true);
        expect(await page.locator('input[name="cf-turnstile-response"]').count(), path).toBe(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(320);
    }
    const user = await newSession(stack!);
    await context.addCookies(sessionCookies(user));
    await page.goto(`${origin}/profile`);
    await page.getByRole('heading', { name: 'Konto, Datenschutz & Export' }).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), '/profile').toBeLessThanOrEqual(320);
    await context.close();
  });
});

describe.skipIf(stack === undefined)('SSR isolation with real sessions', () => {
  it('renders two users requesting the profile at once with their own data', async () => {
    const users = await Promise.all([newSession(stack!), newSession(stack!)]);
    await Promise.all(users.map((user, i) => nameProfile(user.accessToken, `Athlete ${String(i)}`)));
    const pages = await Promise.all(
      users.map(async (user, i) => {
        const res = await fetch(`${origin}/profile`, {
          headers: { cookie: cookieHeader(user, `E2Euser${String(i)}00000000`) },
        });
        return res.text();
      }),
    );
    for (const [i, html] of pages.entries()) {
      expect(html).toContain(users[i]!.email);
      expect(html).toContain(`value="Athlete ${String(i)}"`);
      expect(html).not.toContain(users[1 - i]!.email);
      expect(html).not.toContain(`Athlete ${String(1 - i)}`);
      // Before hydration the form can't submit, and a native submit would POST: no profile field in a URL.
      expect(html).toMatch(/<form[^>]* method="post"/);
      expect(html).toMatch(/<button type="submit"[^>]* disabled=""[^>]*>Save</);
    }
  });
});

describe.skipIf(stack === undefined)('account deletion', () => {
  it('deletes the account only after confirming, signs out and refuses its token', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user, 'E2Edelete0000000'));
    await page.goto(`${origin}/profile`);
    await page.getByRole('heading', { name: 'Delete account' }).waitFor();

    const trigger = page.getByRole('button', { name: 'Delete account…' });
    await trigger.click();
    const cancel = page.getByRole('button', { name: 'Cancel' });
    const confirm = page.getByRole('button', { name: 'Delete permanently' });
    for (const action of [cancel, confirm]) {
      const size = await action.boundingBox();
      expect(size?.width).toBeGreaterThanOrEqual(44);
      expect(size?.height).toBeGreaterThanOrEqual(44);
    }
    await cancel.press('Enter');
    expect(await trigger.evaluate((button) => button === document.activeElement)).toBe(true);
    expect((await apiMe(user.accessToken)).status).toBe(200);

    await page.getByRole('button', { name: 'Delete account…' }).click();
    await page.getByRole('alert').filter({ hasText: 'Are you sure?' }).waitFor();
    await page.getByRole('button', { name: 'Delete permanently' }).click();
    await page.getByRole('status').filter({ hasText: 'Your account has been deleted.' }).waitFor();

    expect((await apiMe(user.accessToken)).status).toBe(401);
    expect((await loginCookies(page)).session).toBeUndefined();
    await page.goto(`${origin}/profile`);
    await page.waitForURL(`${origin}/sign-in?redirect=%2Fprofile`);
    expect(errors).toEqual([]);
    await close();
  });

  it('requests a data export, shows it as being prepared, and sends a download without a ready export back', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user, 'E2Eexport0000000'));
    await page.goto(`${origin}/profile`);
    await page.getByRole('heading', { name: 'Data export as ZIP' }).waitFor();

    await page.getByRole('button', { name: 'Request data export' }).click();
    await page.getByRole('status').filter({ hasText: 'Your export is being prepared.' }).waitFor();
    // One pending export at a time: no button to request another while it runs, also after a reload.
    await page.reload();
    await page.getByRole('status').filter({ hasText: 'Your export is being prepared.' }).waitFor();
    expect(await page.getByRole('button', { name: 'Request data export' }).count()).toBe(0);

    // Nothing is ready yet: no worker runs beside this file, and turbo runs the API's e2e suites, which build every
    // pending export, before this one (README → E2E). The download route sends the browser back to the profile.
    const { sub } = JSON.parse(Buffer.from(user.accessToken.split('.')[1] ?? '', 'base64url').toString()) as {
      sub: string;
    };
    const res = await page.goto(`${origin}/data-export?account=${sub}`);
    expect(res?.url()).toBe(`${origin}/profile`);
    expect(errors).toEqual([]);
    await close();
  });

  it('closes an open confirmation when another tab signs in as someone else', async () => {
    const { page, errors, close } = await open();
    const [first, second] = [await newSession(stack!), await newSession(stack!)];
    await page.context().addCookies(sessionCookies(first, 'E2Edeletefirst00'));
    await page.goto(`${origin}/profile`);
    await page.getByRole('button', { name: 'Delete account…' }).click();
    await page.getByRole('button', { name: 'Delete permanently' }).waitFor();

    // Another tab signs in as `second`; this tab then fetches the profile again (here: its Profile link) and gets
    // that account, while the confirmation was open.
    await page.context().addCookies(sessionCookies(second, 'E2Edeletesecond0'));
    await page.getByRole('link', { name: 'Account & privacy' }).click();
    await page.getByText(second.email).first().waitFor();

    expect(await page.getByRole('button', { name: 'Delete permanently' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Delete account…' }).isVisible()).toBe(true);
    expect((await apiMe(second.accessToken)).status).toBe(200);
    expect((await apiMe(first.accessToken)).status).toBe(200);
    expect(errors).toEqual([]);
    await close();
  });
});

describe.skipIf(stack === undefined)('onboarding and consent', () => {
  it('stores the page language on the profile when onboarding is skipped', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    expect(((await (await apiMe(user.accessToken)).json()) as { locale: string }).locale).toBe('de');
    await page.context().addCookies(sessionCookies(user));
    await page.goto(`${origin}/onboarding`);
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await page.waitForURL(`${origin}/profile`);
    expect(((await (await apiMe(user.accessToken)).json()) as { locale: string }).locale).toBe('en');
    expect(errors).toEqual([]);
    await close();
  });

  // Task 0.13a: height stays locked until the health-data consent is given; the AI consents are separate decisions;
  // withdrawing takes one click, as giving did, and afterwards body data can't be set any more.
  it('onboards with separate consents, then withdraws the health-data consent in the profile', async () => {
    const { page, errors, close } = await open();
    const user = await newSession(stack!);
    await page.context().addCookies(sessionCookies(user));
    await page.goto(`${origin}/onboarding`);
    await page.getByRole('heading', { name: 'Set up Enduva' }).waitFor();
    const height = page.getByLabel('Height (cm)');
    await expect.poll(() => height.isDisabled()).toBe(true);
    const health = page.getByRole('region', { name: 'Processing of your health data' });
    await health.getByRole('button', { name: 'I agree' }).click();
    await health.getByRole('button', { name: 'Withdraw consent' }).waitFor();
    await height.fill('171.5');
    await page.getByLabel('Endurance (running, cycling, swimming)').check();
    const coach = page.getByRole('region', { name: 'AI training analysis and coach' });
    await coach.getByRole('button', { name: 'I agree' }).click();
    await coach.getByRole('button', { name: 'Withdraw consent' }).waitFor();
    await page.getByRole('button', { name: 'Finish' }).click();

    await page.waitForURL(`${origin}/profile`);
    // Finish stores the language the user onboarded in (#143); a new profile starts with the default `de`.
    expect(((await (await apiMe(user.accessToken)).json()) as { locale: string }).locale).toBe('en');
    expect(await page.getByLabel('Height (cm)').inputValue()).toBe('171.5');
    expect(await page.getByLabel('Endurance (running, cycling, swimming)').isChecked()).toBe(true);
    const states = async (name: string) =>
      page
        .getByRole('region', { name })
        .getByText(/^(Not given|Given)$/)
        .textContent();
    expect(await states('Processing of your health data')).toBe('Given');
    expect(await states('AI training analysis and coach')).toBe('Given');
    expect(await states('AI meal recognition')).toBe('Not given');

    const profileHealth = page.getByRole('region', { name: 'Processing of your health data' });
    await profileHealth.getByRole('button', { name: 'Withdraw consent' }).click();
    await profileHealth.getByRole('button', { name: 'I agree' }).waitFor();
    // Without the consent the height is neither shown nor editable (#516), at once and without a reload.
    await expect.poll(() => page.getByLabel('Height (cm)').inputValue()).toBe('');
    expect(await page.getByLabel('Height (cm)').isDisabled()).toBe(true);
    await page.reload();
    expect(await states('Processing of your health data')).toBe('Not given');
    expect(await states('AI training analysis and coach')).toBe('Given');
    // Without the consent the API hides the stored height (#516); saving other fields leaves it alone, so a new grant
    // shows it again.
    expect(await page.getByLabel('Height (cm)').inputValue()).toBe('');
    expect(await page.getByLabel('Height (cm)').isDisabled()).toBe(true);
    await page.getByLabel('Name').fill('Ada Without Consent');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
    await profileHealth.getByRole('button', { name: 'I agree' }).click();
    await profileHealth.getByRole('button', { name: 'Withdraw consent' }).waitFor();
    await expect.poll(() => page.getByLabel('Height (cm)').inputValue()).toBe('171.5');
    // Done once: onboarding now sends the user on to the profile.
    await page.goto(`${origin}/onboarding`);
    await page.waitForURL(`${origin}/profile`);
    expect(errors).toEqual([]);
    await close();
  });
});
