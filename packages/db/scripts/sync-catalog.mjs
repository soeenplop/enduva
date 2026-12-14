// Run daily from cron on the catalog network. Only this process needs the catalog owner login.
import pg from 'pg';
import { main as importBls } from './import-bls.mjs';
import { BATCH, DEFAULT_COUNTRIES, openSource, PRUNE, readProducts, SOURCE_URL, USER_AGENT } from './import-off.mjs';

const base = 'https://static.openfoodfacts.org/data/delta/';

export function plan(index, cursor, refresh) {
  const files = index
    .trim()
    .split(/\s+/)
    .map((name) => {
      const match = /^openfoodfacts_products_(\d{10})_(\d{10})\.json\.gz$/.exec(name);
      if (!match || +match[1] >= +match[2]) throw new Error('Invalid OFF delta index');
      return { name, start: +match[1], end: +match[2] };
    })
    .sort((a, b) => a.end - b.end);
  const latest = files.at(-1).end;
  if (cursor > latest) throw new Error('Stale OFF delta index');
  const pending = files.filter((file) => file.end > cursor);
  const gap = pending.some((file, i) => file.start > (pending[i - 1]?.end ?? cursor));
  // A live dump has no high-water mark. Replay every retained window after a refresh.
  if (refresh || gap) {
    if (files.some((file, i) => i > 0 && file.start > files[i - 1].end)) throw new Error('Discontinuous OFF index');
    return { full: true, boundary: files[0].start, pending: files };
  }
  return { full: false, boundary: cursor, pending };
}

export async function ingest(client, source, full) {
  const { stream, sha256 } = await openSource(source);
  let batch = [];
  let written = 0;
  async function flush() {
    if (!batch.length) return;
    // Use the version-aware upsert for both modes. Only a snapshot may prune.
    const { rows } = await client.query('select app.off_import_products($1::jsonb, false) as n', [
      JSON.stringify(batch),
    ]);
    // A replayed delta must not overwrite metadata for a newer product.
    await client.query(
      `update app.off_products p set display=d.display
        from jsonb_to_recordset($1::jsonb) d(code text,display jsonb,last_modified_t double precision)
        where p.barcode=d.code and p.modified_at is not distinct from to_timestamp(d.last_modified_t)
          and p.display is distinct from d.display`,
      [JSON.stringify(batch.map(({ code, display, last_modified_t }) => ({ code, display, last_modified_t })))],
    );
    written += rows[0].n;
    batch = [];
  }
  const stats = await readProducts(stream, {
    countries: DEFAULT_COUNTRIES,
    consume: async (product) => {
      batch.push(product);
      if (batch.length === BATCH) await flush();
    },
  });
  await flush();
  if (!stats.records) throw new Error('No OFF records');
  if (full) {
    const { rows } = await client.query(
      'select count(*) filter(where imported_at < now()) as missing, count(*) as total from app.off_products where imported_at is not null',
    );
    if (Number(rows[0].total) - Number(rows[0].missing) < Math.max(10000, Number(rows[0].total) * 0.8))
      throw new Error('Incomplete DACH snapshot');
    for (const statement of PRUNE) await client.query(statement);
  }
  return { lastModified: stats.lastModified, lines: stats.lines, matched: stats.matched, written, sha256: sha256() };
}

async function sync(client) {
  const lock = await client.query("select pg_try_advisory_lock(hashtext('enduva.catalog.sync')) as acquired");
  if (!lock.rows[0].acquired) return;
  await client.query(`create table if not exists catalog_migrations.sync_state (
    singleton boolean primary key check (singleton), through_epoch bigint not null, full_month text not null)`);
  const {
    rows: [state],
  } = await client.query('select * from catalog_migrations.sync_state');
  const month = new Date().toISOString().slice(0, 7);
  const response = await fetch(base + 'index.txt', { headers: { 'user-agent': USER_AGENT } });
  if (!response.ok) throw new Error('OFF index unavailable');
  const { full, boundary, pending } = plan(
    await response.text(),
    Number(state?.through_epoch ?? 0),
    state?.full_month !== month,
  );
  if (full) {
    process.env.BLS_DATABASE_URL = process.env.FOOD_CATALOG_OWNER_URL;
    await importBls(['--apply']);
  }
  async function apply(source, end, snapshot) {
    await client.query('begin');
    try {
      const stats = await ingest(client, source, snapshot);
      await client.query(
        `insert into catalog_migrations.sync_state values(true,$1,$2)
         on conflict(singleton) do update set through_epoch=excluded.through_epoch,full_month=excluded.full_month`,
        [end, month],
      );
      await client.query('commit');
      console.log(JSON.stringify({ source, end, ...stats }));
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  }
  if (full) await apply(SOURCE_URL, boundary, true);
  for (const file of pending) await apply(base + file.name, file.end, false);
}

if (import.meta.main) {
  const connectionString = process.env.FOOD_CATALOG_OWNER_URL;
  if (!connectionString) throw new Error('Missing FOOD_CATALOG_OWNER_URL');
  const client = new pg.Client({ connectionString });
  try {
    await client.connect();
    await sync(client);
  } catch (error) {
    console.error('Catalog sync failed', error.name, error.code);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}
