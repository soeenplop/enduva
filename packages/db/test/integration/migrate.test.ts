// The migration runner (src/migrate.ts) on a throwaway database.
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { localPasswords } from '../../scripts/local.mjs';
import { migrateDatabase } from '../../src/migrate.js';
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
