// Imports a DACH subset of Open Food Facts (ODbL 1.0 / DbCL 1.0, https://world.openfoodfacts.org) into the food
// catalog's OFF tables (app.off_*, task 3.2). See README.md → Open Food Facts dataset.
//
//   node scripts/import-off.mjs                    dry run: streams the dump, prints what it would import
//   node scripts/import-off.mjs --out <off.sql>    writes the import as SQL (one transaction)
//   node scripts/import-off.mjs --apply            runs it against $OFF_DATABASE_URL (the migration role)
//
//   --source <file|url>  JSONL dump or delta file, gzipped or not; default: the full OFF JSONL dump (~14 GB gzipped)
//   --countries <list>   OFF country tags to keep, default germany,austria,switzerland
//   --limit <n>          keep at most n products, the most scanned first (default 50000, sized for the Supabase plan)
//   --sha256 <hex>       refuse the file unless its SHA-256 (of the bytes as downloaded) matches
//
// The import is idempotent: products are upserted by barcode through app.off_upsert_products(), the same function
// that caches the API's barcode lookups, so both normalise OFF data identically (the migration documents how). It
// never deletes: products a later dump drops stay until removed by hand, and cached lookups are never touched.
import { createHash } from 'node:crypto';
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { createGunzip } from 'node:zlib';

export const SOURCE_URL = 'https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz';
export const USER_AGENT = 'Enduva/1.0 (https://enduva.de) food catalog import';
export const DEFAULT_COUNTRIES = ['germany', 'austria', 'switzerland'];
export const DEFAULT_LIMIT = 50_000;
/** Products per app.off_upsert_products() call (its maximum is 1000). */
export const BATCH = 1000;
/** Measured bytes per imported product in Postgres, tables and indexes (README.md → size). */
export const BYTES_PER_PRODUCT = 1200;

/** The fields app.off_normalise() reads; everything else of a dump line is dropped right away. */
export const FIELDS = [
  'code',
  'lang',
  'product_name',
  'product_name_de',
  'product_name_en',
  'brands',
  'quantity',
  'product_quantity_unit',
  'serving_quantity',
  'serving_quantity_unit',
  'no_nutrition_data',
  'completeness',
];
export const NUTRIENTS = [
  'energy-kcal_100g',
  'energy-kj_100g',
  'proteins_100g',
  'fat_100g',
  'saturated-fat_100g',
  'carbohydrates_100g',
  'sugars_100g',
  'fiber_100g',
  'salt_100g',
  'alcohol_100g',
];
/** What a product must have to be worth importing: energy and the three macros per 100 g/ml. */
const REQUIRED_MACROS = ['proteins_100g', 'fat_100g', 'carbohydrates_100g'];

const hasValue = (value) =>
  (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '');

/**
 * The product reduced to what we store, with its popularity, or undefined if it isn't wanted: not sold in one of
 * `countries`, no barcode, no name, or no energy and macros.
 */
export function pick(product, countries) {
  if (typeof product !== 'object' || product === null) return undefined;
  const tags = Array.isArray(product.countries_tags) ? product.countries_tags : [];
  if (!tags.some((tag) => countries.has(tag))) return undefined;
  if (typeof product.code !== 'string' || !/^[0-9]{8,14}$/.test(product.code.trim())) return undefined;
  if (!['product_name', 'product_name_de', 'product_name_en'].some((field) => hasValue(product[field])))
    return undefined;
  const nutriments = typeof product.nutriments === 'object' && product.nutriments !== null ? product.nutriments : {};
  if (product.no_nutrition_data === 'on') return undefined;
  if (!hasValue(nutriments['energy-kcal_100g']) && !hasValue(nutriments['energy-kj_100g'])) return undefined;
  if (!REQUIRED_MACROS.every((key) => hasValue(nutriments[key]))) return undefined;
  const kept = {};
  for (const field of FIELDS) if (product[field] !== undefined && product[field] !== null) kept[field] = product[field];
  kept.nutriments = {};
  for (const key of NUTRIENTS) if (hasValue(nutriments[key])) kept.nutriments[key] = nutriments[key];
  const scans = Number(product.unique_scans_n);
  return { product: kept, scans: Number.isFinite(scans) ? scans : 0 };
}

/** Most scanned first, then the more complete, then by barcode, so the cut is deterministic. */
const rank = (a, b) =>
  b.scans - a.scans ||
  (Number(b.product.completeness) || 0) - (Number(a.product.completeness) || 0) ||
  (a.product.code < b.product.code ? -1 : a.product.code > b.product.code ? 1 : 0);

/** Keeps the `limit` best-ranked products of a stream without holding all of them. */
export class TopProducts {
  #items = [];
  #byCode = new Map();
  constructor(limit) {
    this.limit = limit;
  }
  add(item) {
    const code = item.product.code.trim();
    const previous = this.#byCode.get(code);
    // A later line of the same barcode (delta files) replaces the earlier one.
    if (previous) this.#items[this.#items.indexOf(previous)] = item;
    else this.#items.push(item);
    this.#byCode.set(code, item);
    if (this.#items.length >= this.limit * 2) this.#cut();
  }
  #cut() {
    this.#items.sort(rank);
    for (const dropped of this.#items.splice(this.limit)) this.#byCode.delete(dropped.product.code.trim());
  }
  /** The kept products, best first. */
  products() {
    this.#cut();
    return this.#items.map((item) => item.product);
  }
}

/** The lines of `source` (path or URL) as a stream, gunzipped for a `.gz` name, with their SHA-256 at the end. */
export async function openSource(source) {
  let raw;
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { headers: { 'user-agent': USER_AGENT } });
    if (!response.ok || !response.body) throw new Error(`${source}: HTTP ${response.status}`);
    raw = Readable.fromWeb(response.body);
  } else {
    raw = createReadStream(source);
  }
  const hash = createHash('sha256');
  const tap = new Transform({
    transform(chunk, _, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  // gunzip checks the CRC and length of every member, so a truncated or corrupt download fails the import.
  const stages = /\.gz$/.test(new URL(source, 'file:///').pathname) ? [tap, createGunzip()] : [tap];
  let stream = raw;
  for (const stage of stages) {
    const from = stream;
    stream = from.pipe(stage);
    from.on('error', (error) => stage.destroy(error));
  }
  return { stream, sha256: () => hash.digest('hex') };
}

/**
 * Reads JSONL products from a stream and keeps the wanted ones. A malformed line fails the import once more than
 * 1 in 10,000 lines (at least 10) are malformed: a broken dump, not OFF's occasional bad record.
 */
export async function readProducts(stream, { countries, limit }) {
  const wanted = new Set(countries.map((country) => `en:${country}`));
  const top = new TopProducts(limit);
  let lines = 0;
  let malformed = 0;
  let matched = 0;
  let lastModified = 0;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (line.trim() === '') continue;
    lines += 1;
    let product;
    try {
      product = JSON.parse(line);
    } catch {
      malformed += 1;
      continue;
    }
    if (Number.isFinite(product?.last_modified_t)) lastModified = Math.max(lastModified, product.last_modified_t);
    const item = pick(product, wanted);
    if (!item) continue;
    matched += 1;
    top.add(item);
  }
  if (malformed > Math.max(10, lines / 10_000)) throw new Error(`${malformed} of ${lines} lines are no JSON`);
  return {
    products: top.products(),
    lines,
    malformed,
    matched,
    lastModified: lastModified ? new Date(lastModified * 1000).toISOString() : null,
  };
}

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** The import as SQL statements, without BEGIN/COMMIT: one app.off_upsert_products() call per batch. */
export function toSql(products) {
  const out = [];
  for (let i = 0; i < products.length; i += BATCH) {
    out.push(`select app.off_upsert_products(${literal(JSON.stringify(products.slice(i, i + BATCH)))}::jsonb);`);
  }
  return out.join('\n');
}

const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

async function main(args) {
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const out = option('--out');
  const apply = args.includes('--apply');
  if (out && apply) throw new Error('usage: import-off.mjs [--out <file.sql> | --apply] [--source <file|url>] …');
  const source = option('--source') ?? SOURCE_URL;
  const countries = (option('--countries') ?? DEFAULT_COUNTRIES.join(',')).split(',').map((c) => c.trim());
  const limit = Number(option('--limit') ?? DEFAULT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer');
  const expected = option('--sha256');

  const opened = await openSource(source);
  const result = await readProducts(opened.stream, { countries, limit });
  const sha256 = opened.sha256();
  if (expected && expected.toLowerCase() !== sha256)
    throw new Error(`${source} has SHA-256 ${sha256}, expected ${expected}`);
  const summary =
    `${result.products.length} OFF products (${result.matched} matched ${countries.join('/')} of ${result.lines} ` +
    `lines, ${result.malformed} malformed; latest change ${result.lastModified ?? 'unknown'}; SHA-256 ${sha256})`;
  console.log(`${summary}\nestimated size in Postgres: ${megabytes(result.products.length * BYTES_PER_PRODUCT)}`);
  if (result.products.length === 0) throw new Error('nothing to import');
  const statements = toSql(result.products);

  if (out) {
    writeFileSync(
      out,
      `-- Generated by packages/db/scripts/import-off.mjs: ${result.products.length} products.\n` +
        '-- © Open Food Facts contributors, ODbL 1.0 (database) / DbCL 1.0 (contents), https://world.openfoodfacts.org\n' +
        `begin;\n\n${statements}\n\ncommit;\n`,
    );
    console.log(`wrote ${out}`);
    return;
  }
  if (!apply) return;
  const url = process.env.OFF_DATABASE_URL;
  if (!url) throw new Error('--apply needs OFF_DATABASE_URL (the migration role’s direct connection string)');
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin');
    let written = 0;
    for (let i = 0; i < result.products.length; i += BATCH) {
      const { rows } = await client.query('select app.off_upsert_products($1::jsonb) as n', [
        JSON.stringify(result.products.slice(i, i + BATCH)),
      ]);
      written += rows[0].n;
    }
    await client.query('commit');
    console.log(`imported ${written} OFF products`);
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
