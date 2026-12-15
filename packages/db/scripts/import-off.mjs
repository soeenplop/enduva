// Imports a DACH subset of Open Food Facts (ODbL 1.0 / DbCL 1.0, https://world.openfoodfacts.org) into the food
// catalog's OFF tables (catalog.off_*, task 3.2). See README.md → Open Food Facts dataset.
//
//   node scripts/import-off.mjs                    dry run: streams the dump, prints what it would import
//   node scripts/import-off.mjs --out <off.sql>    writes the import as SQL (one transaction)
//   node scripts/import-off.mjs --apply --sha256 <hex>
//                                                  runs it against $OFF_DATABASE_URL (as food_catalog_app)
//
//   --source <file|url>  JSONL dump or delta file, gzipped or not; default: the full OFF JSONL dump (~14 GB gzipped)
//   --delta              the source is a delta file: upserts eligible products without pruning
//   --countries <list>   OFF country tags to keep, default germany,austria,switzerland
//   --limit <n|all>      full import: keep the n most scanned products (default all), or every DACH product
//   --sha256 <hex>       refuse the file unless its SHA-256 (of the bytes as downloaded) matches; required by --apply
//
// The import is idempotent and goes through catalog.off_import_products(), which normalises OFF data like the API's
// barcode lookup cache (the migration documents how) and never replaces a product with an older version. A full
// import then drops the products of earlier imports it no longer keeps from the subset, so it stays at --limit: it
// deletes them, unless a barcode lookup fetched them (`looked_up_at`); those stay cached and are only unmarked.
import { createHash } from 'node:crypto';
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable, Transform } from 'node:stream';
import { createGunzip } from 'node:zlib';

export const SOURCE_URL = 'https://static.openfoodfacts.org/data/openfoodfacts-products.jsonl.gz';
export const USER_AGENT = 'Enduva/1.0 (https://enduva.de) food catalog import';
export const DEFAULT_COUNTRIES = ['germany', 'austria', 'switzerland'];
export const DEFAULT_LIMIT = Infinity;
/** Products per catalog.off_import_products() call (its maximum is 1000). */
export const BATCH = 1000;
/** Measured bytes per imported product in Postgres, tables and indexes (README.md → size). */
export const BYTES_PER_PRODUCT = 1200;

/** The fields catalog.off_normalise() reads; everything else of a dump line is dropped right away. */
export const FIELDS = [
  'code',
  'lang',
  'product_name',
  'product_name_de',
  'product_name_en',
  'brands',
  'quantity',
  'product_quantity',
  'product_quantity_unit',
  'serving_quantity',
  'serving_quantity_unit',
  'nutrition_data_per',
  'no_nutrition_data',
  'completeness',
  'last_modified_t',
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
/** Category tags kept from the dump so `catalog.off_normalise()` distinguishes liquid-basis products from volume-sold solids. */
export const LIQUID_CATEGORIES = new Set([
  'en:beverages',
  'en:oils',
  'en:vegetable-oils',
  'en:vinegars',
  'en:soy-sauces',
  'en:liquid-seasonings',
  'en:soups',
  'en:broths',
  'en:syrups',
]);
/** The largest value catalog.off_normalise() accepts per nutrient (per 100 g/ml); anything else it drops. */
const MAX = { 'energy-kcal_100g': 900, 'energy-kj_100g': 3800 };
/** What a product must have to be worth importing: energy and the three macros per 100 g/ml. */
const REQUIRED_MACROS = ['proteins_100g', 'fat_100g', 'carbohydrates_100g'];

const hasValue = (value) =>
  (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '');

/** Whether catalog.off_number() keeps the nutrient: a number, or a numeric string with `.` or `,`, in [0, max]. */
export function validNutrient(key, value) {
  let number;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && /^\s*[0-9]{1,6}([.,][0-9]{1,6})?\s*$/.test(value))
    number = Number(value.trim().replace(',', '.'));
  return Number.isFinite(number) && number >= 0 && number <= (MAX[key] ?? 100);
}

/** The barcode as catalog.off_normalise() stores it: trimmed, a 9- to 12-digit code (UPC-A) zero-padded to 13. */
export const canonicalBarcode = (code) => {
  const trimmed = code.trim();
  return trimmed.length >= 9 && trimmed.length <= 12 ? trimmed.padStart(13, '0') : trimmed;
};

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
  // Current OFF exports use a normalized set. Never mix prepared or per-serving values into as-sold data.
  const set = product.nutrition?.aggregated_set;
  if (set) {
    if (set.preparation !== 'as_sold' || !['100g', '100ml'].includes(set.per)) return undefined;
    const values = {};
    for (const key of NUTRIENTS) {
      const name = key.slice(0, -5);
      const nutrient = set.nutrients?.[name];
      const unit = { 'energy-kj': 'kJ', 'energy-kcal': 'kcal', alcohol: '% vol' }[name] ?? 'g';
      if (nutrient?.unit === unit) values[key] = nutrient.value;
    }
    product = { ...product, nutriments: values, nutrition_data_per: set.per };
  }
  const nutriments = typeof product.nutriments === 'object' && product.nutriments !== null ? product.nutriments : {};
  if (['on', 'true', '1', true, 1].includes(product.no_nutrition_data)) return undefined;
  const valid = (key) => validNutrient(key, nutriments[key]);
  if (!valid('energy-kcal_100g') && !valid('energy-kj_100g')) return undefined;
  if (!REQUIRED_MACROS.every(valid)) return undefined;
  const kept = {};
  for (const field of FIELDS) if (product[field] !== undefined && product[field] !== null) kept[field] = product[field];
  // Liquid tags only drive the legacy volume heuristic. An explicit aggregate already defines the basis.
  if (!set && Array.isArray(product.categories_tags)) {
    const liquidTags = [...new Set(product.categories_tags.filter((tag) => LIQUID_CATEGORIES.has(tag)))];
    if (liquidTags.length > 0) kept.categories_tags = liquidTags;
  }
  kept.code = canonicalBarcode(product.code);
  // Only keep selected front revisions and short product designations. Never trust upstream URLs.
  const display = {};
  for (const [tag, code] of [
    ['en:germany', 'DE'],
    ['en:austria', 'AT'],
    ['en:switzerland', 'CH'],
  ]) {
    if (Array.isArray(product.countries_tags) && product.countries_tags.includes(tag)) display['market_' + code] = '1';
  }
  const stores = [
    ...(Array.isArray(product.stores_tags) ? product.stores_tags : []),
    ...(typeof product.stores === 'string' ? product.stores.split(',') : []),
  ];
  for (const store of stores.slice(0, 80)) {
    if (typeof store !== 'string') continue;
    const key = store
      .toLowerCase()
      .replace(/^\w\w:/, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .replace(/^aldi(nord|süd|sued|sud)$/, 'aldi');
    if (key && key.length <= 40) display['store_' + key] = '1';
  }
  for (const locale of new Set(['de', 'en', product.lang])) {
    if (typeof locale !== 'string' || !/^[a-z]{2}$/.test(locale)) continue;
    const label = product['generic_name_' + locale] || (product.lang === locale && product.generic_name);
    if (typeof label === 'string' && label.trim()) display[locale] = label.trim().slice(0, 180);
    const rev = product.images?.selected?.front?.[locale]?.rev ?? product.images?.['front_' + locale]?.rev;
    if (/^[0-9]{1,10}$/.test(String(rev))) display['front_' + locale] = String(rev);
  }
  if (Object.keys(display).length) kept.display = display;
  kept.nutriments = {};
  for (const key of NUTRIENTS) if (valid(key)) kept.nutriments[key] = nutriments[key];
  const scans = Number(product.unique_scans_n);
  return { product: kept, scans: Number.isFinite(scans) ? scans : 0 };
}

/** Most scanned first, then the more complete, then by barcode, so the cut is deterministic. */
const rank = (a, b) =>
  b.scans - a.scans ||
  b.completeness - a.completeness ||
  (a.product.code < b.product.code ? -1 : a.product.code > b.product.code ? 1 : 0);

/**
 * Keeps the `limit` best-ranked products of a stream without holding all of them. Lines are grouped by the canonical
 * barcode (a UPC-A and its EAN-13 form are one product): a later line's data replaces the earlier one, but the product
 * keeps the better rank of the two. A kept product's rank never drops, so a product a cut dropped (beaten by `limit`
 * others) could never have come back, and the kept top `limit` are exact however a barcode's lines are spread.
 */
export class TopProducts {
  #items = [];
  #byCode = new Map();
  constructor(limit) {
    this.limit = limit;
  }
  add({ product, scans }) {
    const line = { product, scans, completeness: Number(product.completeness) || 0 };
    const previous = this.#byCode.get(product.code);
    if (previous) {
      if (rank(previous, line) >= 0) Object.assign(previous, line);
      else previous.product = product;
      return;
    }
    this.#items.push(line);
    this.#byCode.set(product.code, line);
    if (this.#items.length >= this.limit * 2) this.#cut();
  }
  #cut() {
    this.#items.sort(rank);
    for (const dropped of this.#items.splice(this.limit)) this.#byCode.delete(dropped.product.code);
  }
  /** The kept products, best first. */
  products() {
    this.#cut();
    return this.#items.map((item) => item.product);
  }
}

/** `source` for messages: a URL without its userinfo, query and fragment (a signed URL's credentials). */
export function sourceLabel(source) {
  if (!/^https?:\/\//.test(source)) return source;
  const url = new URL(source);
  return `${url.origin}${url.pathname}`;
}

/** The lines of `source` (path or URL) as a stream, gunzipped for a `.gz` name, with their SHA-256 at the end. */
export async function openSource(source) {
  let raw;
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { headers: { 'user-agent': USER_AGENT } });
    if (!response.ok || !response.body) throw new Error(`${sourceLabel(source)}: HTTP ${response.status}`);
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
export async function readProducts(stream, { countries, limit, consume }) {
  const wanted = new Set(countries.map((country) => `en:${country}`));
  const top = new TopProducts(limit);
  let lines = 0;
  let malformed = 0;
  let records = 0;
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
    if (typeof product?.code === 'string' && /^\d+$/.test(product.code) && Number.isFinite(product.last_modified_t))
      records++;
    const item = pick(product, wanted);
    if (!item) continue;
    matched += 1;
    if (consume) await consume(item.product);
    else top.add(item);
  }
  if (malformed > Math.max(10, lines / 10_000)) throw new Error(`${malformed} of ${lines} lines are no JSON`);
  return {
    products: top.products(),
    lines,
    records,
    malformed,
    matched,
    lastModified: lastModified ? new Date(lastModified * 1000).toISOString() : null,
  };
}

const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;

/**
 * After a full import, in its transaction: drops the products of earlier imports this one no longer keeps from the
 * subset. Those a barcode lookup fetched stay cached, unmarked; the others are deleted. The delete comes first and
 * rechecks `looked_up_at` on any row a lookup changed meanwhile, so a row a lookup stamps between the two statements
 * is not deleted but unmarked by the update.
 */
export const PRUNE = [
  'delete from catalog.off_products where imported_at < now() and looked_up_at is null;',
  'update catalog.off_products set imported_at = null where imported_at < now();',
];

/**
 * The import as SQL statements, without BEGIN/COMMIT: one catalog.off_import_products() call per batch, then for a full
 * import the prune.
 */
export function toSql(products, { delta = false } = {}) {
  const out = [];
  for (let i = 0; i < products.length; i += BATCH) {
    const batch = literal(JSON.stringify(products.slice(i, i + BATCH)));
    out.push(`select catalog.off_import_products(${batch}::jsonb, false);`);
  }
  if (!delta) out.push(...PRUNE);
  return out.join('\n');
}

const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

export function parseLimit(value) {
  if (value === undefined || value === 'all') return Infinity;
  const limit = Number(value ?? DEFAULT_LIMIT);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer or all');
  return limit;
}

async function main(args) {
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const out = option('--out');
  const apply = args.includes('--apply');
  const delta = args.includes('--delta');
  if (out && apply) throw new Error('usage: import-off.mjs [--out <file.sql> | --apply] [--source <file|url>] …');
  const source = option('--source') ?? SOURCE_URL;
  const countries = (option('--countries') ?? DEFAULT_COUNTRIES.join(',')).split(',').map((c) => c.trim());
  const limit = delta ? Infinity : parseLimit(option('--limit'));
  const expected = option('--sha256')?.toLowerCase();
  if (apply && !/^[0-9a-f]{64}$/.test(expected ?? ''))
    throw new Error('--apply needs --sha256 <hex>, the expected SHA-256 of the source (README.md → DACH import)');

  const opened = await openSource(source);
  const result = await readProducts(opened.stream, { countries, limit });
  const sha256 = opened.sha256();
  if (expected && expected !== sha256)
    throw new Error(`${sourceLabel(source)} has SHA-256 ${sha256}, expected ${expected}`);
  const summary =
    `${result.products.length} OFF products (${result.matched} matched ${countries.join('/')} of ${result.lines} ` +
    `lines, ${result.malformed} malformed; latest change ${result.lastModified ?? 'unknown'}; SHA-256 ${sha256})`;
  console.log(`${summary}\nestimated size in Postgres: ${megabytes(result.products.length * BYTES_PER_PRODUCT)}`);
  if (!delta && result.products.length === 0) throw new Error('nothing to import');

  if (out) {
    writeFileSync(
      out,
      `-- Generated by packages/db/scripts/import-off.mjs: ${result.products.length} products.\n` +
        '-- © Open Food Facts contributors, ODbL 1.0 (database) / DbCL 1.0 (contents), https://world.openfoodfacts.org\n' +
        `begin;\n\n${toSql(result.products, { delta })}\n\ncommit;\n`,
    );
    console.log(`wrote ${out}`);
    return;
  }
  if (!apply) return;
  const url = process.env.OFF_DATABASE_URL;
  if (!url) throw new Error('--apply needs OFF_DATABASE_URL (the connection string of food_catalog_app)');
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin');
    let written = 0;
    for (let i = 0; i < result.products.length; i += BATCH) {
      const { rows } = await client.query('select catalog.off_import_products($1::jsonb, $2) as n', [
        JSON.stringify(result.products.slice(i, i + BATCH)),
        false,
      ]);
      written += rows[0].n;
    }
    let pruned = 0;
    if (!delta) for (const statement of PRUNE) pruned += (await client.query(statement)).rowCount ?? 0;
    await client.query('commit');
    console.log(`wrote ${written} OFF products, dropped ${pruned} no longer kept`);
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
