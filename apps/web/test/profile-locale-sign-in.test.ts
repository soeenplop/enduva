import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cookies = vi.hoisted(() => [] as [string, string, Record<string, unknown>][]);
vi.mock('@tanstack/react-start/server', () => ({
  getRequest: () => new Request('https://app.test/sign-in'),
  setCookie: (name: string, value: string, options: Record<string, unknown>) => cookies.push([name, value, options]),
}));
const { applyProfileLocale } = await import('../src/auth/locale.server');

const me = (locale: string, onboardingCompletedAt: string | null = '2026-12-01T10:00:00.000Z') =>
  new Response(JSON.stringify({ id: '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f', locale, onboardingCompletedAt }), {
    headers: { 'content-type': 'application/json', etag: '"1"' },
  });

describe('applyProfileLocale', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv('ENDUVA_API_URL', 'http://api.test');
    vi.stubEnv('ENDUVA_WEB_ORIGIN', 'https://app.test');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    cookies.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('sets the locale cookie to the language the profile stores', async () => {
    fetchMock.mockResolvedValue(me('de'));
    await applyProfileLocale('token');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect((url as URL).href).toBe('http://api.test/v1/me');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
    expect(cookies).toEqual([
      ['enduva-locale', 'de', { path: '/', maxAge: 34_560_000, sameSite: 'lax', secure: true }],
    ]);
  });

  it('keeps the browser language for a profile that has not been onboarded (its locale is only the default)', async () => {
    fetchMock.mockResolvedValue(me('de', null));
    await applyProfileLocale('token');
    expect(cookies).toEqual([]);
  });

  it('leaves the cookie alone when the profile cannot be read', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'unavailable' }), { status: 503 }));
    await applyProfileLocale('token');
    fetchMock.mockRejectedValue(new Error('offline'));
    await applyProfileLocale('token');
    expect(cookies).toEqual([]);
  });
});
