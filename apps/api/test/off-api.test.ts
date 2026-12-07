// The Open Food Facts product API client (task 3.2): User-Agent, unknown barcodes, rate limit and failures.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffApi, OffUnavailableError } from '../src/foods/off-api.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('OffApi', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads a product with only the fields we store, naming the app', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ status: 1, product: { code: '12345678' } }));
    expect(await new OffApi('https://off.test').fetch('12345678')).toEqual({ code: '12345678' });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/^https:\/\/off\.test\/api\/v2\/product\/12345678\?fields=code,lang,product_name,/);
    expect(new Headers(init?.headers).get('user-agent')).toBe('Enduva/1.0 (https://enduva.de)');
  });

  it('remembers an unknown barcode for an hour', async () => {
    let now = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ status: 0 }, 404));
    const api = new OffApi('https://off.test', () => now);
    expect(await api.fetch('12345678')).toBeNull();
    expect(await api.fetch('12345678')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 60 * 60_000 + 1;
    expect(await api.fetch('12345678')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stays below the OFF rate limit', async () => {
    let now = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ status: 1, product: {} }));
    const api = new OffApi('https://off.test', () => now);
    for (let i = 0; i < 60; i++) await api.fetch(`${10000000 + i}`);
    await expect(api.fetch('20000000')).rejects.toThrow(OffUnavailableError);
    now = 60_001;
    await expect(api.fetch('20000000')).resolves.toEqual({});
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a server error', async () => json({}, 502)],
    ['no product in the answer', async () => json({ status: 1 })],
  ])('reports %s as unavailable', async (_, answer) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(answer);
    await expect(new OffApi('https://off.test').fetch('12345678')).rejects.toThrow(OffUnavailableError);
  });
});
