// A fake of Hevy's public API (api.hevyapp.com) on loopback, for the Hevy sync tests (#293): CI never calls Hevy. It
// answers like the documented API (developers.hevy.com/docs, OpenAPI 0.0.1) from the fixtures a test puts in, checks
// the `api-key` header and records every call.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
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
  /** Answers requests to these paths (with query) with `503` and an empty body. */
  failing: Set<string>;
  /** The user's workouts, as `GET /v1/workouts` lists them: by start time, newest first. */
  workouts: Record<string, unknown>[];
  /** Workout events, newest first; `GET /v1/workouts/events` filters them by `since`. */
  events: { readonly at: string; readonly event: Record<string, unknown> }[];
  /** The user's routines, as `GET /v1/routines` lists them. */
  routines: Record<string, unknown>[];
  /** Exercise templates by id. */
  templates: Map<string, Record<string, unknown>>;
  /** Runs (and is awaited) before each request is answered, with its path and query: a test's interleaving. */
  onRequest: ((path: string) => unknown) | undefined;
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
    failing: new Set(),
    workouts: [],
    events: [],
    routines: [],
    templates: new Map(),
    onRequest: undefined,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://hevy');
    const apiKey = req.headers['api-key'] as string | undefined;
    const path = `${url.pathname}${url.search}`;
    fake.calls.push({ path, apiKey });
    void Promise.resolve(fake.onRequest?.(path)).then(() => answer(req, res, url, apiKey));
  });
  const answer = (req: IncomingMessage, res: ServerResponse, url: URL, apiKey: string | undefined) => {
    const send = (status: number, body?: object) =>
      body === undefined
        ? res.writeHead(status).end()
        : res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (fake.status !== undefined) return send(fake.status);
    if (fake.failing.has(`${url.pathname}${url.search}`)) return send(503);
    if (apiKey === undefined || !fake.keys.has(apiKey)) return send(401, { error: 'Unauthorized' });
    if (req.method === 'GET' && url.pathname === '/v1/user/info')
      return send(200, {
        data: { id: HEVY_USER_ID, username: 'jane_lifts', name: 'Jane', url: 'https://hevy.com/user/jane_lifts' },
      });
    const page = Number(url.searchParams.get('page') ?? '1');
    const size = Number(url.searchParams.get('pageSize') ?? '10');
    const paged = (key: string, items: unknown[]) => {
      if (size > 10) return send(400, { error: 'Invalid page size' });
      const pages = Math.ceil(items.length / size);
      // Like Hevy: a page past the last is 404.
      if (page > Math.max(pages, 1)) return send(404, { error: 'Page not found' });
      return send(200, { page, page_count: pages, [key]: items.slice((page - 1) * size, page * size) });
    };
    if (req.method === 'GET' && url.pathname === '/v1/workouts') {
      const sorted = [...fake.workouts].sort((a, b) => String(b['start_time']).localeCompare(String(a['start_time'])));
      return paged('workouts', sorted);
    }
    if (req.method === 'GET' && url.pathname === '/v1/workouts/events') {
      const since = Date.parse(url.searchParams.get('since') ?? '1970-01-01T00:00:00Z');
      return paged(
        'events',
        fake.events.filter((e) => Date.parse(e.at) > since).map((e) => e.event),
      );
    }
    if (req.method === 'GET' && url.pathname === '/v1/routines') return paged('routines', fake.routines);
    const template = /^\/v1\/exercise_templates\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && template !== null) {
      const found = fake.templates.get(decodeURIComponent(template[1]!));
      return found === undefined ? send(404, { error: 'Exercise template not found' }) : send(200, found);
    }
    return send(404, { error: 'Not found' });
  };
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(fake, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}
