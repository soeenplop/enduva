import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { ingest, plan } from '../scripts/sync-catalog.mjs';

const first = 'openfoodfacts_products_1700000000_1700100000.json.gz';
const second = 'openfoodfacts_products_1700100000_1700200000.json.gz';
const index = [second, first].join('\n');
describe('catalog cron', () => {
  it('catches up oldest first and skips committed files', () => {
    expect(plan(index, 1700000000, false).pending.map((f) => f.name)).toEqual([first, second]);
    expect(plan(index, 1700100000, false).pending.map((f) => f.name)).toEqual([second]);
    expect(plan(index, 1700200000, false).pending).toEqual([]);
    expect(plan(index, 1700000000, false).full).toBe(false);
  });
  it('refreshes on first run, month change and gaps', () => {
    expect(plan(index, 0, false).full).toBe(true);
    expect(plan(index, 1700200000, true).full).toBe(true);
    expect(plan(second, 1700000000, false).full).toBe(true);
    expect(() => plan(first, 1700200000, false)).toThrow('Stale');
    expect(() => plan('../' + first, 0, true)).toThrow('Invalid');
  });
  it('upserts new barcodes, never prunes a delta or a suspiciously small snapshot', async () => {
    const queries: string[] = [];
    const client = {
      query: async (sql: string) => {
        queries.push(sql);
        return { rows: [{ n: 1, total: 1, missing: 0 }] };
      },
    };
    const fixture = fileURLToPath(new URL('fixtures/off/products.jsonl', import.meta.url));
    expect((await ingest(client, fixture, false)).matched).toBeGreaterThan(0);
    expect(queries).toEqual(['select app.off_import_products($1::jsonb, false) as n']);
    await expect(ingest(client, fixture, true)).rejects.toThrow('Incomplete');
    expect(queries.join(' ')).not.toContain('delete');
  });
});
