// SSR verification for `/s/$token` (task 1.10b, #47): verifies exact security/caching headers (`Cache-Control: no-store`,
// `Pragma: no-cache`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`) on BOTH 200 and 404 responses,
// genuine HTTP 404 on missing/revoked/invalid tokens, immediate revocation effect, and zero authenticated user state leak.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PublicActivityShare } from '@enduva/api-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const VALID_TOKEN = 'share-token-valid-'.padEnd(43, 'a');
const MISSING_TOKEN = 'share-token-missing-'.padEnd(43, 'b');

let activeShare: PublicActivityShare | null = null;
const INTERNAL_SECRET = 'internal-client-ip-secret-for-tests-0123456789';
const apiCalls: {
  path: string;
  authorization?: string | undefined;
  clientIp?: string | string[] | undefined;
  secret?: string | string[] | undefined;
}[] = [];

const stub = createServer((req, res) => {
  apiCalls.push({
    path: req.url ?? '',
    authorization: req.headers.authorization,
    clientIp: req.headers['x-enduva-client-ip'],
    secret: req.headers['x-enduva-internal-secret'],
  });
  const json = (status: number, body: object, contentType = 'application/json') =>
    res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store' }).end(JSON.stringify(body));

  if (req.url === `/v1/shares/${VALID_TOKEN}` && activeShare !== null) {
    return json(200, activeShare);
  }
  return json(
    404,
    { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found' },
    'application/problem+json',
  );
});

type Server = { fetch(req: Request): Promise<Response> };
let server: Server;

beforeAll(async () => {
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    ENDUVA_API_URL: stubUrl,
    ENDUVA_MAP_STYLE_URL: 'https://tiles.example/styles/liberty',
    ENDUVA_INTERNAL_CLIENT_IP_SECRET: INTERNAL_SECRET,
  });
  ({ default: server } = (await import(new URL('../dist/server/server.js', import.meta.url).href)) as {
    default: Server;
  });
});

afterAll(() => {
  stub.close();
});

const sampleShare = (): PublicActivityShare => ({
  sport: 'run',
  startedAt: '2026-11-29T15:30:00Z',
  timeZone: 'Europe/Berlin',
  durationS: 3948,
  movingTimeS: 3900,
  distanceM: 14_200,
  elevationGainM: 112,
  pace: { unitM: 1000, seconds: 275 },
  avgSpeedMps: 3.64,
  title: 'Lake tempo run',
  description: 'Steady negative split along the water.',
  includeRoute: false,
  includeHeartRate: false,
  splits: [
    { index: 0, startS: 0, endS: 275, elapsedS: 275, movingS: 275, distanceM: 1000 },
    { index: 1, startS: 275, endS: 545, elapsedS: 270, movingS: 270, distanceM: 1000 },
  ],
});

function expectPublicShareHeaders(res: Response) {
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('pragma')).toBe('no-cache');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  expect(res.headers.getSetCookie()).toEqual([]);
}

describe('SSR public share route (/s/$token)', () => {
  it('renders 200 with required security/no-store headers and never leaks signed-in session state', async () => {
    activeShare = sampleShare();
    apiCalls.length = 0;

    // Even if the visitor carries an active session cookie, `/s/$token` must stay strictly unauthenticated.
    const jwt = `e30.${Buffer.from(JSON.stringify({ sub: 'user-1', email: 'private-viewer@example.com' })).toString('base64url')}.sig`;
    const tokens = Buffer.from(JSON.stringify([jwt, 'refresh-1', 4_102_444_800])).toString('base64url');
    const cookie = `__Host-enduva-login=a.AAAAAAAAAAAAAAAA; __Host-enduva-session-a=AAAAAAAAAAAAAAAA.${tokens}`;

    const res = await server.fetch(
      new Request(`https://app.example/s/${VALID_TOKEN}`, {
        // Traefik appends the peer it saw; anything to its left came from the client.
        headers: { cookie, 'accept-language': 'en', 'x-forwarded-for': '198.51.100.1, 203.0.113.7' },
      }),
    );
    expect(res.status).toBe(200);
    expectPublicShareHeaders(res);

    const html = await res.text();
    expect(html).toContain('Lake tempo run');
    expect(html).toContain('14.2 km');
    expect(html).toContain('Route map hidden');
    expect(html).toContain('Heart rate data is hidden in this share.');
    expect(html).toContain('name="referrer" content="no-referrer"');
    expect(html).toContain('name="robots" content="noindex, nofollow"');
    expect(html).not.toContain('private-viewer@example.com');
    expect(html).not.toContain('Sign out');
    // The visitor's IP reaches the API with the shared secret, so throttling stays per visitor.
    expect(apiCalls).toEqual([
      {
        path: `/v1/shares/${VALID_TOKEN}`,
        authorization: undefined,
        clientIp: '203.0.113.7',
        secret: INTERNAL_SECRET,
      },
    ]);
  });

  it('returns genuine HTTP 404 with no-store headers immediately after revocation and for missing/invalid tokens', async () => {
    // Revoke the share immediately and verify the next SSR render returns 404 with no-store.
    activeShare = null;
    const revoked = await server.fetch(new Request(`https://app.example/s/${VALID_TOKEN}`));
    expect(revoked.status).toBe(404);
    expectPublicShareHeaders(revoked);
    expect(await revoked.text()).toContain('Shared activity unavailable');

    // German localized 404 for missing token.
    const missingDe = await server.fetch(
      new Request(`https://app.example/s/${MISSING_TOKEN}`, {
        headers: { cookie: 'enduva-locale=de' },
      }),
    );
    expect(missingDe.status).toBe(404);
    expectPublicShareHeaders(missingDe);
    expect(await missingDe.text()).toContain('Geteilte Aktivität nicht verfügbar');

    // Malformed short token returns 404 with no-store without even hitting the upstream API.
    const callsBefore = apiCalls.length;
    const malformed = await server.fetch(new Request('https://app.example/s/too-short'));
    expect(malformed.status).toBe(404);
    expectPublicShareHeaders(malformed);
    expect(apiCalls.length).toBe(callsBefore);
  });
});
