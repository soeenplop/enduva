import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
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
  it('replays retained windows after a snapshot and resumes at the last committed boundary', () => {
    const recovery = plan(index, 1690000000, false);
    expect(recovery.boundary).toBe(1700000000);
    expect(recovery.pending.map((f) => f.name)).toEqual([first, second]);
    expect(plan(index, recovery.boundary, false)).toEqual({ ...recovery, full: false });
    expect(plan(index, recovery.pending[0]!.end, false).pending.map((f) => f.name)).toEqual([second]);
    expect(plan(index, 1700200000, true)).toEqual(recovery);
  });
  it('rejects compressed JSON errors but accepts real records outside DACH', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'off-sync-'));
    const path = join(dir, 'delta.json.gz');
    const client = { query: async () => ({ rows: [] }) };
    try {
      writeFileSync(path, gzipSync(JSON.stringify({ error: 'temporarily unavailable' })));
      await expect(ingest(client, path, false)).rejects.toThrow('No OFF records');
      writeFileSync(
        path,
        gzipSync(JSON.stringify({ code: '3017620422003', countries_tags: ['en:france'], last_modified_t: 1700000000 })),
      );
      expect((await ingest(client, path, false)).matched).toBe(0);
    } finally {
      rmSync(dir, { recursive: true });
    }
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
    expect(queries[0]).toBe('select app.off_import_products($1::jsonb, false) as n');
    expect(queries[1]).toContain('p.modified_at is not distinct from to_timestamp(d.last_modified_t)');
    await expect(ingest(client, fixture, true)).rejects.toThrow('Incomplete');
    expect(queries.join(' ')).not.toContain('delete');
  });
});
