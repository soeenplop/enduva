// The Open Food Facts product API client (task 3.2): User-Agent, unknown barcodes, rate limits and failures.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OffApi, OffRateLimitedError, OffUnavailableError } from '../src/foods/off-api.js';

const USER = 'user-a';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('OffApi', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads a product with only the fields we store, naming the app', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ status: 1, product: { code: '12345678' } }));
    expect(await new OffApi('https://off.test').fetch('12345678', USER)).toEqual({ code: '12345678' });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toMatch(/^https:\/\/off\.test\/api\/v2\/product\/12345678\?fields=code,lang,/);
    // The package quantity, label's nutrient basis, beverage category tag and version timestamp are read with the product.
    const parsedUrl = new URL(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
    const fields = parsedUrl.searchParams.get('fields')?.split(',') ?? [];
    expect(fields).toEqual(
      expect.arrayContaining([
        'product_name',
        'generic_name',
        'generic_name_de',
        'generic_name_en',
        'images',
        'product_quantity',
        'nutrition_data_per',
        'categories_tags',
        'last_modified_t',
      ]),
    );
    expect(new Headers(init?.headers).get('user-agent')).toBe('Enduva/1.0 (https://enduva.de)');
  });

  it('remembers an unknown barcode for an hour', async () => {
    let now = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ status: 0 }, 404));
    const api = new OffApi('https://off.test', () => now);
    expect(await api.fetch('12345678', USER)).toBeNull();
    expect(await api.fetch('12345678', USER)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 60 * 60_000 + 1;
    expect(await api.fetch('12345678', USER)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('stays within OFF’s 15 reads per minute, at most 5 of them per user', async () => {
    let now = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ status: 1, product: {} }));
    const api = new OffApi('https://off.test', () => now);
    for (let i = 0; i < 5; i++) await api.fetch(`${10000000 + i}`, USER);
    await expect(api.fetch('20000000', USER)).rejects.toThrow(OffRateLimitedError);
    for (let i = 0; i < 10; i++) await api.fetch(`${30000000 + i}`, `user-${i % 2}`);
    const shared = api.fetch('20000000', 'user-c');
    await expect(shared).rejects.toThrow(OffUnavailableError);
    await expect(shared).rejects.not.toThrow(OffRateLimitedError);
    now = 60_001;
    await expect(api.fetch('20000000', USER)).resolves.toEqual({});
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['a server error', async () => json({}, 502)],
    ['no product in the answer', async () => json({ status: 1 })],
    ['a 404 that isn’t OFF’s not-found answer', async () => new Response('<html>Not Found</html>', { status: 404 })],
  ])('reports %s as unavailable', async (_, answer) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(answer);
    await expect(new OffApi('https://off.test').fetch('12345678', USER)).rejects.toThrow(OffUnavailableError);
  });
});
