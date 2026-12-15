// The migration runner (src/migrate.ts) on a throwaway database.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { localPasswords } from '../../scripts/local.mjs';
import { bootstrap, type MigrationGate, migrateDatabase, readMigrations } from '../../src/migrate.js';
import { scratchDatabase, type ScratchDatabase } from './scratch-database.js';

const repositorySql = fileURLToPath(new URL('../../../../db', import.meta.url));

let sqlDir: string;
let scratch: ScratchDatabase;
beforeAll(async () => {
  sqlDir = await mkdtemp(join(tmpdir(), 'enduva-db-'));
  await cp(repositorySql, sqlDir, { recursive: true });
  scratch = await scratchDatabase('enduva_migrate_test');
});
afterAll(async () => {
  await scratch.drop();
  await rm(sqlDir, { recursive: true, force: true });
});

const migrate = () => migrateDatabase({ adminUrl: scratch.url, passwords: localPasswords, sqlDir });
const ledger = async () =>
  (await scratch.query<{ name: string }>('select name from enduva_migrations.applied order by version')).map(
    ({ name }) => name,
  );

// One database through its life, so the tests run in order and build on each other.
it('creates and migrates the database once, also when two runs start together', async () => {
  const [first, second] = await Promise.all([migrate(), migrate()]);
  const applied = [...first, ...second];
  expect(applied.length).toBeGreaterThan(10);
  expect(await ledger()).toEqual(applied.map(({ name }) => name));
  expect(await migrate()).toEqual([]);
});

it('applies a new file as enduva_owner', async () => {
  await writeFile(join(sqlDir, 'migrations', '29990101000000_probe.sql'), 'create table app.probe (id int);');
  expect((await migrate()).map(({ name }) => name)).toEqual(['probe']);
  const rows = await scratch.query("select relowner::regrole::text as owner from pg_class where relname = 'probe'");
  expect(rows).toEqual([{ owner: 'enduva_owner' }]);
});

it('leaves neither objects nor a ledger row of a file that fails', async () => {
  const broken = join(sqlDir, 'migrations', '29990102000000_broken.sql');
  await writeFile(broken, 'create table app.half (id int);\nselect 1 / 0;');
  await expect(migrate()).rejects.toThrow('29990102000000_broken.sql failed: division by zero');
  expect(await scratch.query("select from pg_class where relname = 'half'")).toEqual([]);
  expect(await ledger()).not.toContain('broken');
  await rm(broken);
});

it('refuses a file that ends or rolls back the transaction, before running any of it', async () => {
  const escape = join(sqlDir, 'migrations', '29990102100000_escape.sql');
  for (const control of ['commit', 'rollback', 'end', 'begin', 'savepoint s', 'start transaction']) {
    await writeFile(escape, `create table app.escaped (id int);\n${control};\nselect 1 / 0;`);
    await expect(migrate()).rejects.toThrow('29990102100000_escape.sql controls the transaction');
    expect(await scratch.query("select from pg_class where relname = 'escaped'")).toEqual([]);
    expect(await ledger()).not.toContain('escape');
  }
  await rm(escape);
});

it('gives a migration no way to change roles: that is the bootstrap', async () => {
  const roles = join(sqlDir, 'migrations', '29990103000000_roles.sql');
  for (const statement of ['create role escape', 'alter role enduva_api bypassrls', 'set role postgres']) {
    await writeFile(roles, `reset role;\n${statement};`);
    await expect(migrate()).rejects.toThrow('permission denied');
  }
  await rm(roles);
});

it('restores changed role attributes and passwords', async () => {
  await scratch.query('alter role enduva_backup createdb');
  expect(await migrate()).toEqual([]);
  const rows = await scratch.query("select rolcreatedb from pg_roles where rolname = 'enduva_backup'");
  expect(rows).toEqual([{ rolcreatedb: false }]);
});

it('refuses a short password and names the role, not the value', async () => {
  const run = migrateDatabase({
    adminUrl: scratch.url,
    passwords: { ...localPasswords, enduva_backup: 'short' },
    sqlDir,
  });
  await expect(run).rejects.toThrow('The password of enduva_backup needs at least 16 characters');
});

it('runs under the receipt gate only from the receipt baseline, and changes nothing when it refuses', async () => {
  const files = await readMigrations(sqlDir);
  const migrations = Object.fromEntries(files.map((f) => [`${f.version}_${f.name}.sql`, f.sha256]));
  const applied = await scratch.query<{ version: string; sha256: string }>(
    'select version, sha256 from enduva_migrations.applied order by version',
  );
  const withGate = (gate: MigrationGate) =>
    migrateDatabase({ adminUrl: scratch.url, passwords: localPasswords, sqlDir, gate });
  expect(await withGate({ baseline: applied, migrations })).toEqual([]);
  // A baseline the database is ahead of passes too (a resumed deploy); one it differs from refuses before bootstrap.
  expect(await withGate({ baseline: applied.slice(0, 1), migrations })).toEqual([]);
  await scratch.query('alter role enduva_backup createdb');
  await expect(withGate({ baseline: [], migrations: {} })).rejects.toThrow('files differ from the receipt');
  const ahead = [...applied, { version: '29991231000000', sha256: 'f'.repeat(64) }];
  await expect(withGate({ baseline: ahead, migrations })).rejects.toThrow('behind the receipt');
  const rows = await scratch.query("select rolcreatedb from pg_roles where rolname = 'enduva_backup'");
  expect(rows).toEqual([{ rolcreatedb: true }]);
  expect(await migrate()).toEqual([]);
});

it('sends the passwords only once the server logs neither statements nor their parameters', async () => {
  // Logging everything for this database, as an operator debugging it might.
  await scratch.query("alter database enduva_migrate_test set log_statement = 'all'");
  await scratch.query('alter database enduva_migrate_test set log_min_duration_statement = 0');
  const client = new pg.Client({ connectionString: scratch.url });
  await client.connect();
  const seen: Record<string, string>[] = [];
  const watched = {
    query: async (text: string, values?: unknown[]) => {
      if (text.includes('set_config')) {
        const { rows } = await client.query<Record<string, string>>(
          `select current_setting('log_statement') as statement,
                  current_setting('log_min_duration_statement') as duration,
                  current_setting('log_min_error_statement') as error,
                  current_setting('log_parameter_max_length') as parameters,
                  current_setting('log_parameter_max_length_on_error') as on_error`,
        );
        seen.push(rows[0]!);
      }
      return client.query(text, values);
    },
  } as unknown as Pick<pg.Client, 'query'>;
  try {
    await bootstrap(watched, await readFile(join(sqlDir, 'bootstrap.sql'), 'utf8'), localPasswords);
  } finally {
    await client.end();
    await scratch.query('alter database enduva_migrate_test reset log_statement');
    await scratch.query('alter database enduva_migrate_test reset log_min_duration_statement');
  }
  expect(seen).toHaveLength(5);
  for (const settings of seen)
    expect(settings).toEqual({ statement: 'none', duration: '-1', error: 'panic', parameters: '0', on_error: '0' });
});
