// `GET /data-export` (src/profile/data-export.server.ts): the ZIP is streamed only for the account the profile page
// showed. A stale tab whose browser has signed in as someone else since gets no download.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ current: null as { accessToken: string } | null, dropped: 0 }));
vi.mock('../src/auth/session.server', () => ({
  getSession: () => Promise.resolve(session.current),
  dropSession: () => {
    session.dropped += 1;
    return Promise.resolve();
  },
}));

const { downloadExport } = await import('../src/profile/data-export.server');

const USER_A = '0000000a-0000-4000-8000-00000000000a';
const USER_B = '0000000b-0000-4000-8000-00000000000b';
const token = (sub: string) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;
const get = (account?: string) =>
  downloadExport(new Request(`http://web.test/data-export${account === undefined ? '' : `?account=${account}`}`));

describe('GET /data-export', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv('ENDUVA_API_URL', 'http://api.test');
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    session.current = null;
    session.dropped = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('streams the ZIP of the account the page showed, with its session', async () => {
    session.current = { accessToken: token(USER_B) };
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    fetchMock.mockResolvedValue(
      new Response(zip, {
        headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="e.zip"' },
      }),
    );
    const res = await get(USER_B);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="e.zip"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(zip);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect((url as URL).href).toBe('http://api.test/v1/me/export/download');
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token(USER_B)}`);
  });

  it.each([
    ['another account than the page showed (a stale tab)', USER_A],
    ['no account', undefined],
  ])('downloads nothing for %s and goes back to the profile', async (_case, account) => {
    session.current = { accessToken: token(USER_B) };
    const res = await get(account);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/profile');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a signed-out browser to sign-in', async () => {
    const res = await get(USER_A);
    expect(res.headers.get('location')).toBe('/sign-in?redirect=%2Fprofile');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('goes back to the profile when nothing is ready, and drops a refused session', async () => {
    session.current = { accessToken: token(USER_A) };
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 404 }));
    expect((await get(USER_A)).headers.get('location')).toBe('/profile');
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    expect((await get(USER_A)).headers.get('location')).toBe('/sign-in?redirect=%2Fprofile');
    expect(session.dropped).toBe(1);
  });
});
