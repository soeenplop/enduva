// A fake of Hevy's public API (api.hevyapp.com) on loopback, for the Hevy sync tests (#293): CI never calls Hevy. It
// answers like the documented API (developers.hevy.com/docs, OpenAPI 0.0.1) from the fixtures a test puts in, checks
// the `api-key` header and records every call.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface HevyCall {
  readonly path: string;
  readonly apiKey: string | undefined;
}

export interface FakeHevy {
  readonly url: string;
  readonly calls: HevyCall[];
  /** Keys Hevy accepts; any other gets `401`. */
  readonly keys: Set<string>;
  /** Answers every request with this status and an empty body instead (Hevy down: 503, rate limit: 429). */
  status: number | undefined;
  close: () => Promise<void>;
}

export const HEVY_USER_ID = '9c465af3-de7d-42bc-9c7c-f0170396358b';

export async function startFakeHevy(): Promise<FakeHevy> {
  let server!: Server;
  const fake: FakeHevy = {
    url: '',
    calls: [],
    keys: new Set(),
    status: undefined,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://hevy');
    const apiKey = req.headers['api-key'] as string | undefined;
    fake.calls.push({ path: `${url.pathname}${url.search}`, apiKey });
    const send = (status: number, body?: object) =>
      body === undefined
        ? res.writeHead(status).end()
        : res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (fake.status !== undefined) return send(fake.status);
    if (apiKey === undefined || !fake.keys.has(apiKey)) return send(401, { error: 'Unauthorized' });
    if (req.method === 'GET' && url.pathname === '/v1/user/info')
      return send(200, {
        data: { id: HEVY_USER_ID, username: 'jane_lifts', name: 'Jane', url: 'https://hevy.com/user/jane_lifts' },
      });
    return send(404, { error: 'Not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(fake, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}
