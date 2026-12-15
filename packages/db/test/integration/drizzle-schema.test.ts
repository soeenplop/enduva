// The migrated database has exactly the tables, columns, constraints and indexes that src/schema describes. Drizzle
// exports its schema as SQL, which goes into an empty database; both are then read from the catalog, so the comparison
// doesn't depend on how either SQL is written. What the schema doesn't describe (RLS, grants, functions, triggers) is
// covered by catalog.test.ts.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { localUrl } from '../../scripts/local.mjs';
import { scratchDatabase, type ScratchDatabase } from './scratch-database.js';
import { adminUrl, openDatabase } from './support.js';

const packageDir = fileURLToPath(new URL('../..', import.meta.url));

const SCHEMAS = "('app', 'catalog', 'privacy_log')";

const INVENTORY = `
  with t as (
    select c.oid, n.nspname || '.' || c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ${SCHEMAS} and c.relkind in ('r', 'p')
  )
  select name || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
    || case when a.attnotnull then ' not null' else '' end
    || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
    || case when a.attidentity <> '' then ' identity' else '' end
    || case when a.attgenerated <> '' then ' generated' else '' end as line
  from t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum
  union all
  select name || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid)
  from t join pg_constraint k on k.conrelid = t.oid where k.contype <> 'n'
  union all
  select pg_get_indexdef(i.indexrelid) from t join pg_index i on i.indrelid = t.oid
  order by 1`;

let scratch: ScratchDatabase;
beforeAll(async () => {
  scratch = await scratchDatabase('enduva_schema_test');
});
afterAll(() => scratch.drop());

it('matches the Drizzle schema', async () => {
  const exported = execFileSync('pnpm', ['exec', 'drizzle-kit', 'export', '--config', 'drizzle.config.mjs'], {
    cwd: packageDir,
    encoding: 'utf8',
  });
  await createEmpty('enduva_schema_test');
  await scratch.query(`
    create schema extensions;
    create extension pg_trgm with schema extensions;
    create extension unaccent with schema extensions;`);
  await scratch.query(exported);
  const expected = await scratch.query<{ line: string }>(INVENTORY);

  const migrated = openDatabase(adminUrl());
  try {
    const { rows } = await migrated.$client.query<{ line: string }>(INVENTORY);
    expect(rows.length).toBeGreaterThan(500);
    expect(rows.map(({ line }) => line)).toEqual(expected.map(({ line }) => line));
  } finally {
    await migrated.$client.end();
  }
});

async function createEmpty(name: string): Promise<void> {
  const server = openDatabase(localUrl('postgres', 'postgres'));
  try {
    await server.$client.query(`create database ${name}`);
  } finally {
    await server.$client.end();
  }
}
