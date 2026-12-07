// The Hevy API client's readers (#293) against a mocked fetch: paging, the two event variants and the typed errors.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { HevyApi, HevyApiError } from '../src/hevy/hevy-api.js';

const [workout] = JSON.parse(readFileSync(new URL('fixtures/hevy/workouts.json', import.meta.url), 'utf8')) as Record<
  string,
  unknown
>[];

function api(answer: (url: URL) => Response) {
  const urls: URL[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(new Headers(init?.headers).get('api-key')).toBe('fake');
    urls.push(url);
    return Promise.resolve(answer(url));
  }) as typeof fetch;
  return { client: new HevyApi('https://hevy.example.test', 'fake', fetchFn), urls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('HevyApi', () => {
  it('reads a later page of workouts', async () => {
    const { client, urls } = api(() => json({ page: 2, page_count: 3, workouts: [workout] }));
    const page = await client.workouts(2);
    expect(page).toMatchObject({ page: 2, page_count: 3 });
    expect(page.workouts.map((w) => w.id)).toEqual([workout!.id]);
    expect(urls[0]!.pathname).toBe('/v1/workouts');
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ page: '2', pageSize: '10' });
  });

  it('reads a page mixing updated and deleted events', async () => {
    const since = new Date('2026-12-01T10:00:00Z');
    const { client, urls } = api(() =>
      json({
        page: 1,
        page_count: 1,
        events: [
          { type: 'updated', workout },
          { type: 'deleted', id: 'b459cba5-cd6d-463c-abd6-54f8eafcadcb', deleted_at: '2026-12-02T10:00:00Z' },
        ],
      }),
    );
    const { events } = await client.events(since, 1);
    expect(events.map((e) => (e.type === 'updated' ? ['updated', e.workout.id] : ['deleted', e.id]))).toEqual([
      ['updated', workout!.id],
      ['deleted', 'b459cba5-cd6d-463c-abd6-54f8eafcadcb'],
    ]);
    expect(urls[0]!.pathname).toBe('/v1/workouts/events');
    expect(urls[0]!.searchParams.get('since')).toBe(since.toISOString());
  });

  it('types the failures: 429 without Retry-After, a refused key, a missing template, an unreadable answer', async () => {
    const failure = async (response: Response) =>
      api(() => response)
        .client.workouts(1)
        .then(
          () => undefined,
          (error: unknown) => (error instanceof HevyApiError ? [error.kind, error.status] : error),
        );
    expect(await failure(new Response(null, { status: 429 }))).toEqual(['rate_limited', 429]);
    expect(await failure(new Response(null, { status: 401 }))).toEqual(['invalid_key', 401]);
    expect(await failure(new Response(null, { status: 404 }))).toEqual(['not_found', 404]);
    expect(await failure(new Response(null, { status: 502 }))).toEqual(['unavailable', 502]);
    expect(await failure(json({ page: 1 }))).toEqual(['unavailable', 200]);
  });
});
