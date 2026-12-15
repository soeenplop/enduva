// Imports BLS 4.0 (Bundeslebensmittelschlüssel, Max Rubner-Institut, CC BY 4.0, https://blsdb.de) into the food
// catalog's BLS tables (catalog.bls_*, task 3.1). See README.md → BLS food dataset.
//
//   node scripts/import-bls.mjs --out <bls.sql>        writes the import as SQL (one transaction)
//   node scripts/import-bls.mjs --apply                runs it against $BLS_DATABASE_URL (as food_catalog_app)
//
//   --source <file>   BLS_4_0_2025_DE.zip or BLS_4_0_Daten_2025_DE.xlsx; without it the pinned ZIP is downloaded
//   --unpinned        accept a file that isn't the pinned release (fixtures, only with --out); never prunes
//
// The import is idempotent: it upserts by BLS code and replaces the translations and servings of every imported food.
// A pinned (complete) release also deletes foods it no longer contains. Changes we make to the data (CC BY 4.0
// requires indicating them): only the components are kept, not their origin and reference columns; traces and values
// below a detection or quantification limit become 0 with a qualifier; English search aliases are added; servings are
// ours (seed/bls/servings.json).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

import { unzipSync, strFromU8 } from 'fflate';

export const SOURCE_URL = 'https://blsdb.de/assets/uploads/BLS_4_0_2025_DE.zip';
/** SHA-256 of BLS_4_0_Daten_2025_DE.xlsx in the release ZIP of 2025-12-11. */
export const XLSX_SHA256 = '524bbefe25b691f5cb3de7a9f3e27fa2967aebfeabf217d99414ba7806e78c60';
const XLSX_NAME = 'BLS_4_0_Daten_2025_DE.xlsx';
const SERVINGS = new URL('../seed/bls/servings.json', import.meta.url);

export const QUALIFIERS = ['TR', '<LOD', '<LOQ', '<LOD or <LOQ'];
export const SERVING_UNITS = [
  'piece',
  'slice',
  'portion',
  'cup',
  'glass',
  'tablespoon',
  'teaspoon',
  'handful',
  'package',
];
/** Components every food must be able to carry; the header must have them. */
const REQUIRED = ['ENERCC', 'ENERCJ', 'PROT625', 'FAT', 'CHO', 'SUGAR', 'FIBT', 'FASAT', 'NACL'];

/** English aliases: common wordings BLS doesn't use, so "whole grain bread" finds "Wholemeal bread". */
const EN_ALIASES = [[/\bwholemeal\b/gi, 'whole grain']];

/** `replacement` in the case of `match`: "Whole grain" for "Wholemeal", "WHOLE GRAIN" for "WHOLEMEAL". */
const inCaseOf = (match, replacement) => {
  if (match === match.toUpperCase()) return replacement.toUpperCase();
  if (match[0] === match[0].toUpperCase()) return replacement[0].toUpperCase() + replacement.slice(1);
  return replacement;
};

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity) =>
    entity[0] === '#'
      ? String.fromCodePoint(Number.parseInt(entity.slice(entity[1] === 'x' ? 2 : 1), entity[1] === 'x' ? 16 : 10))
      : XML_ENTITIES[entity],
  );
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decodeXml(m[1])).join('');
const columnIndex = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The first worksheet of an .xlsx as rows of cell values (strings, numbers or null). */
export function readSheet(xlsx) {
  const files = unzipSync(xlsx, {
    filter: (file) => file.name === 'xl/sharedStrings.xml' || file.name === 'xl/worksheets/sheet1.xml',
  });
  const sheet = files['xl/worksheets/sheet1.xml'];
  if (!sheet) throw new Error('the workbook has no first worksheet');
  const shared = files['xl/sharedStrings.xml']
    ? [...strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];
  const rows = [];
  for (const row of strFromU8(sheet).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const values = [];
    for (const cell of row[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const type = /\bt="(\w+)"/.exec(cell[2])?.[1] ?? 'n';
      const body = cell[3] ?? '';
      const raw = /<v>([^<]*)<\/v>/.exec(body)?.[1];
      let value = null;
      if (type === 'inlineStr') value = textOf(body);
      else if (raw === undefined) value = null;
      else if (type === 's') value = shared[Number(raw)] ?? null;
      else if (type === 'n') value = Number(raw);
      else value = decodeXml(raw);
      values[columnIndex(cell[1])] = value;
    }
    rows.push(Array.from(values, (value) => value ?? null));
  }
  return rows;
}

/** The value of one component cell: a number, a qualifier (0), or missing (undefined). */
export function componentValue(cell) {
  if (cell === null || cell === '' || cell === '-') return undefined;
  if (typeof cell === 'number' && Number.isFinite(cell)) return { value: cell };
  const text = String(cell).trim();
  if (QUALIFIERS.includes(text)) return { value: 0, qualifier: text };
  // The documentation names a decimal comma for text values.
  const number = Number(text.replace(',', '.'));
  if (text !== '' && Number.isFinite(number)) return { value: number };
  throw new Error(`unexpected value ${JSON.stringify(cell)}`);
}

/** The foods of the main data file: code, names, note and components per 100 g. */
export function parseBls(rows) {
  const [header, ...data] = rows;
  if (!header || header[0] !== 'BLS Code' || header[1] !== 'Lebensmittelbezeichnung' || header[2] !== 'Food name') {
    throw new Error('not the BLS 4.0 main data file: unexpected first columns');
  }
  const components = [];
  let noteColumn = -1;
  for (let i = 3; i < header.length;) {
    const title = String(header[i] ?? '');
    if (title === 'Hinweis') {
      noteColumn = i;
      i += 1;
      continue;
    }
    const code = /^(\S+) .*\[[^\]/]+\/100g\]$/.exec(title)?.[1];
    if (!code || header[i + 1] !== `${code} Datenherkunft` || header[i + 2] !== `${code} Referenz`) {
      throw new Error(`unexpected column ${i + 1}: ${JSON.stringify(title)}`);
    }
    components.push({ code, column: i });
    i += 3;
  }
  const missing = REQUIRED.filter((code) => !components.some((c) => c.code === code));
  if (missing.length > 0) throw new Error(`components missing: ${missing.join(', ')}`);

  const seen = new Set();
  return data
    .filter((row) => row.some((cell) => cell !== null))
    .map((row, index) => {
      const code = String(row[0] ?? '');
      const where = `row ${index + 2} (${code})`;
      if (!/^[A-Z][0-9A-Z]{6}$/.test(code)) throw new Error(`${where}: malformed BLS code`);
      if (seen.has(code)) throw new Error(`${where}: duplicate BLS code`);
      seen.add(code);
      const de = String(row[1] ?? '').trim();
      const en = String(row[2] ?? '').trim();
      if (!de || !en || de.length > 200 || en.length > 200) throw new Error(`${where}: missing or overlong name`);
      const values = {};
      const qualifiers = {};
      for (const { code: component, column } of components) {
        let parsed;
        try {
          parsed = componentValue(row[column] ?? null);
        } catch (error) {
          throw new Error(`${where}, ${component}: ${error.message}`, { cause: error });
        }
        if (parsed === undefined) continue;
        values[component] = parsed.value;
        if (parsed.qualifier) qualifiers[component] = parsed.qualifier;
      }
      const note = noteColumn >= 0 && row[noteColumn] ? String(row[noteColumn]).trim().slice(0, 1000) : null;
      return { code, de, en, note, values, qualifiers };
    })
    .filter((food) => Object.keys(food.values).length > 0);
}

/** Our English search aliases of a BLS English name. */
export function englishAliases(name) {
  const aliases = new Set();
  for (const [pattern, replacement] of EN_ALIASES) {
    const alias = name.replace(pattern, (match) => inCaseOf(match, replacement));
    if (alias !== name) aliases.add(alias);
  }
  return [...aliases];
}

/** Checks the servings file against the foods: known codes and units, grams in range. */
export function checkServings(servings, codes) {
  for (const [code, units] of Object.entries(servings)) {
    if (!codes.has(code)) continue;
    for (const [unit, grams] of Object.entries(units)) {
      if (!SERVING_UNITS.includes(unit)) throw new Error(`servings of ${code}: unknown unit ${unit}`);
      if (typeof grams !== 'number' || !(grams > 0 && grams <= 5000)) {
        throw new Error(`servings of ${code}: ${unit} has ${grams} g`);
      }
    }
  }
}

const literal = (value) => (value === null ? 'null' : `'${String(value).replaceAll("'", "''")}'`);
const textArray = (values) => `array[${values.map(literal).join(', ')}]::text[]`;
const json = (value) => `${literal(JSON.stringify(value))}::jsonb`;

/** Statements in chunks, so no single statement grows unbounded. */
function* chunked(items, size) {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}

/**
 * The import as SQL statements, without BEGIN/COMMIT (the caller runs them in one transaction). `prune` also deletes
 * BLS foods the import doesn't contain.
 */
export function toSql(foods, { servings = {}, prune = false } = {}) {
  const codes = new Set(foods.map((food) => food.code));
  checkServings(servings, codes);
  const out = [];
  for (const chunk of chunked(foods, 500)) {
    const list = textArray(chunk.map((food) => food.code));
    out.push(
      `insert into catalog.bls_foods (code, note) values\n${chunk.map((f) => `(${literal(f.code)}, ${literal(f.note)})`).join(',\n')}\n` +
        'on conflict (code) do update set note = excluded.note, imported_at = now();',
      `insert into catalog.bls_nutrients (bls_code, values, qualifiers) values\n${chunk
        .map((f) => `(${literal(f.code)}, ${json(f.values)}, ${json(f.qualifiers)})`)
        .join(
          ',\n',
        )}\non conflict (bls_code) do update set values = excluded.values, qualifiers = excluded.qualifiers;`,
      `delete from catalog.bls_translations where bls_code = any(${list});`,
      `insert into catalog.bls_translations (bls_code, locale, name, aliases) values\n${chunk
        .flatMap((f) => [
          `(${literal(f.code)}, 'de', ${literal(f.de)}, '{}')`,
          `(${literal(f.code)}, 'en', ${literal(f.en)}, ${textArray(englishAliases(f.en))})`,
        ])
        .join(',\n')};`,
      `delete from catalog.bls_servings where bls_code = any(${list});`,
    );
    const rows = chunk.flatMap((f) =>
      Object.entries(servings[f.code] ?? {}).map(([unit, grams]) => `(${literal(f.code)}, ${literal(unit)}, ${grams})`),
    );
    if (rows.length > 0)
      out.push(`insert into catalog.bls_servings (bls_code, unit, grams) values\n${rows.join(',\n')};`);
  }
  if (prune) out.push(`delete from catalog.bls_foods where code <> all(${textArray([...codes])});`);
  return out.join('\n\n');
}

/** The main data file: the .xlsx itself, or taken from the release ZIP. */
export function dataFile(buffer) {
  const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (!isZip) throw new Error('neither a ZIP nor an .xlsx file');
  const entries = unzipSync(buffer, { filter: (file) => file.name.endsWith(XLSX_NAME) });
  const found = Object.values(entries);
  if (found.length === 1) return found[0];
  // No such entry: the file is the .xlsx itself (also a ZIP container).
  return buffer;
}

export async function main(args) {
  const option = (name) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  const out = option('--out');
  const apply = args.includes('--apply');
  const unpinned = args.includes('--unpinned');
  if (Boolean(out) === apply)
    throw new Error('usage: import-bls.mjs (--out <file.sql> | --apply) [--source <file>] [--unpinned]');
  if (apply && unpinned)
    throw new Error('--apply refuses --unpinned: only the pinned release may be written to a database');
  const source = option('--source');
  const input = source
    ? readFileSync(source)
    : Buffer.from(await (await fetch(SOURCE_URL, { headers: { 'user-agent': 'enduva-bls-import' } })).arrayBuffer());
  const xlsx = dataFile(new Uint8Array(input));
  const hash = createHash('sha256').update(xlsx).digest('hex');
  if (!unpinned && hash !== XLSX_SHA256) throw new Error(`${XLSX_NAME} has SHA-256 ${hash}, expected ${XLSX_SHA256}`);

  const foods = parseBls(readSheet(xlsx));
  if (!foods.length) throw new Error('No BLS foods with nutrients');
  const servings = JSON.parse(readFileSync(SERVINGS, 'utf8'));
  const statements = toSql(foods, { servings, prune: !unpinned });
  const summary = `${foods.length} BLS foods (${unpinned ? `unpinned, SHA-256 ${hash}` : 'BLS 4.0, pinned'})`;

  if (out) {
    writeFileSync(
      out,
      `-- Generated by packages/db/scripts/import-bls.mjs: ${summary}.\n` +
        '-- Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut, CC BY 4.0 (changes: see the script).\n' +
        `begin;\n\n${statements}\n\ncommit;\n`,
    );
    console.log(`wrote ${out}: ${summary}`);
    return;
  }
  const url = process.env.BLS_DATABASE_URL;
  if (!url) throw new Error('--apply needs BLS_DATABASE_URL (the connection string of food_catalog_app)');
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('begin');
    await client.query(statements);
    await client.query('commit');
    console.log(`imported ${summary}`);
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
