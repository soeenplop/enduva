// The migration runner (src/migrate.ts) on a throwaway database.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { localPasswords } from '../../scripts/local.mjs';
import { bootstrap, type MigrationGate, migrateDatabase, readMigrations, runFile, urlAs } from '../../src/migrate.js';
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

it('sends a fragment without words too, so a malformed file fails instead of half applying', async () => {
  const fragment = join(sqlDir, 'migrations', '29990102050000_fragment.sql');
  await writeFile(fragment, 'create table app.review_fragment (id int); );');
  await expect(migrate()).rejects.toThrow('29990102050000_fragment.sql failed: syntax error');
  expect(await scratch.query("select from pg_class where relname = 'review_fragment'")).toEqual([]);
  expect(await ledger()).not.toContain('fragment');
  await rm(fragment);
});

it('refuses a file that ends or rolls back the transaction, before running any of it', async () => {
  const escape = join(sqlDir, 'migrations', '29990102100000_escape.sql');
  const controls = [
    'commit',
    'rollback',
    'end',
    'begin',
    'savepoint s',
    'start transaction',
    "prepare transaction 'x'",
  ];
  // A `--` comment ends at a bare carriage return too, so the statement after it runs.
  for (const control of [...controls, 'commit and chain', 'rollback and chain', 'abort and chain', 'end and chain'])
    for (const comment of ['', ' -- note\r', ' -- note\r\n', ' /* a /* b */ c */ ']) {
      await writeFile(escape, `create table app.escaped (id int);${comment}\n${control};\nselect 1 / 0;`);
      await expect(migrate()).rejects.toThrow('29990102100000_escape.sql controls the transaction');
      expect(await scratch.query("select from pg_class where relname = 'escaped'")).toEqual([]);
      expect(await ledger()).not.toContain('escape');
    }
  await rm(escape);
});

it('rolls back a file that ends the transaction even if the scan missed it', async () => {
  // The scan is bypassed: runFile gets the statements as a careless split would give them.
  const migrator = new pg.Client({
    connectionString: urlAs(scratch.url, 'enduva_migrator', localPasswords.enduva_migrator),
  });
  await migrator.connect();
  const file = { version: '29990102200000', name: 'unscanned', sha256: 'x', sql: '' };
  try {
    for (const control of ['commit', 'commit and chain', "prepare transaction 'x'", 'rollback', 'rollback and chain']) {
      const statements = ['create table app.unscanned (id int)', control, 'create table app.after (id int)'];
      await expect(
        runFile(
          migrator,
          file,
          statements.map((text) => ({ text })),
        ),
      ).rejects.toThrow(
        /29990102200000_unscanned\.sql failed: (migration 29990102200000 ended the runner's transaction|the file left the runner's transaction)/,
      );
      expect(await scratch.query("select relname from pg_class where relname in ('unscanned', 'after')")).toEqual([]);
      expect(await ledger()).not.toContain('unscanned');
      expect(await scratch.query('select gid from pg_prepared_xacts')).toEqual([]);
    }
  } finally {
    await migrator.end();
  }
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
  // A valid baseline followed by a row this set doesn't know: refused before bootstrap too.
  await scratch.query(
    `begin;
     select set_config('enduva.migration_complete', '29991231000000', true);
     insert into enduva_migrations.applied (version, name, sha256) values ('29991231000000', 'stray', 'x');
     commit;`,
  );
  await expect(withGate({ baseline: applied, migrations })).rejects.toThrow('which is not in this migration set');
  await scratch.query("delete from enduva_migrations.applied where version = '29991231000000'");
  const rows = await scratch.query("select rolcreatedb from pg_roles where rolname = 'enduva_backup'");
  expect(rows).toEqual([{ rolcreatedb: true }]);
  // Under the gate a missing database is an error, not created.
  const missing = scratch.url.replace(/\/enduva_migrate_test$/, '/enduva_migrate_missing');
  await expect(
    migrateDatabase({ adminUrl: missing, passwords: localPasswords, sqlDir, gate: { baseline: [], migrations } }),
  ).rejects.toThrow('does not exist');
  expect(await scratch.query("select from pg_database where datname = 'enduva_migrate_missing'")).toEqual([]);
  expect(await migrate()).toEqual([]);
});

it('never sends a plaintext password, and logs nothing while it sends the verifiers', async () => {
  // Logging everything for this database, as an operator debugging it might, auto_explain with parameters included.
  const settings = {
    log_statement: "'all'",
    log_min_duration_statement: '0',
    session_preload_libraries: "'auto_explain'",
    'auto_explain.log_min_duration': '0',
    'auto_explain.log_parameter_max_length': '-1',
  };
  for (const [name, value] of Object.entries(settings))
    await scratch.query(`alter database enduva_migrate_test set ${name} = ${value}`);
  const client = new pg.Client({ connectionString: scratch.url });
  await client.connect();
  const sent: string[] = [];
  const seen: Record<string, string>[] = [];
  const watched = {
    query: async (text: string, values?: unknown[]) => {
      sent.push(text, ...(values ?? []).map(String));
      if (text.includes('set_config')) {
        const { rows } = await client.query<Record<string, string>>(
          `select current_setting('log_statement') as statement,
                  current_setting('log_min_duration_statement') as duration,
                  current_setting('log_min_error_statement') as error,
                  current_setting('log_parameter_max_length') as parameters,
                  current_setting('log_parameter_max_length_on_error') as on_error,
                  current_setting('auto_explain.log_min_duration') as explain`,
        );
        seen.push(rows[0]!);
      }
      return client.query(text, values);
    },
  } as unknown as Pick<pg.Client, 'query'>;
  try {
    const { rows } = await client.query<{ loaded: boolean }>(
      "select current_setting('auto_explain.log_min_duration', true) = '0' as loaded",
    );
    expect(rows).toEqual([{ loaded: true }]);
    await bootstrap(watched, await readFile(join(sqlDir, 'bootstrap.sql'), 'utf8'), localPasswords);
  } finally {
    await client.end();
    for (const name of Object.keys(settings)) await scratch.query(`alter database enduva_migrate_test reset ${name}`);
  }
  for (const password of Object.values(localPasswords))
    expect(sent.filter((text) => text.includes(password))).toEqual([]);
  expect(seen).toHaveLength(5);
  for (const quiet of seen)
    expect(quiet).toEqual({
      statement: 'none',
      duration: '-1',
      error: 'panic',
      parameters: '0',
      on_error: '0',
      explain: '-1',
    });
  // The verifiers are the passwords: every login still connects with its own.
  for (const role of [
    'enduva_migrator',
    'enduva_api_login',
    'enduva_worker_login',
    'food_catalog_app',
    'enduva_backup',
  ] as const) {
    const login = new pg.Client({ connectionString: urlAs(scratch.url, role, localPasswords[role]) });
    await login.connect();
    await login.end();
  }
});

it('refuses a plaintext password given to bootstrap.sql by hand', async () => {
  const client = new pg.Client({ connectionString: scratch.url });
  await client.connect();
  try {
    await client.query('begin');
    for (const role of [
      'enduva_migrator',
      'enduva_api_login',
      'enduva_worker_login',
      'food_catalog_app',
      'enduva_backup',
    ])
      await client.query('select set_config($1, $2, true)', [`enduva.verifier.${role}`, 'plaintext-password-0123']);
    await expect(client.query(await readFile(join(sqlDir, 'bootstrap.sql'), 'utf8'))).rejects.toThrow(
      'is not a SCRAM-SHA-256 verifier',
    );
  } finally {
    await client.query('rollback');
    await client.end();
  }
});

it('indexes existing streams across page boundaries and preserves writes during rollout', async () => {
  const upgrade = await scratchDatabase('enduva_effort_upgrade');
  const dir = await mkdtemp(join(tmpdir(), 'enduva-effort-'));
  const run = () => migrateDatabase({ adminUrl: upgrade.url, passwords: localPasswords, sqlDir: dir });
  try {
    await cp(join(repositorySql, 'bootstrap.sql'), join(dir, 'bootstrap.sql'));
    await cp(join(repositorySql, 'migrations'), join(dir, 'migrations'), {
      recursive: true,
      filter: (source) => !source.endsWith('.sql') || source < join(repositorySql, 'migrations', '20261222002511'),
    });
    await run();
    await upgrade.query(`do $$
      declare u uuid := gen_random_uuid();
      begin
        insert into app.profiles (user_id,display_name,locale,time_zone) values (u,'Test','en','UTC');
        perform set_config('request.jwt.claims', json_build_object('sub',u)::text, true);
        insert into app.activities (id,user_id,sport,started_at,time_zone,duration_s,source)
          select gen_random_uuid(),u,'run',now(),'UTC',500,'manual' from generate_series(1,130);
        insert into app.activity_streams (activity_id,user_id,sample_count,duration_s,channels,preview,best_efforts)
          select id,u,2,500,'{}','{}','[{"distanceM":1000,"elapsedS":330},{"distanceM":1000,"elapsedS":340}]'
          from app.activities;
      end $$`);
    const install = async (name: string) => {
      await cp(join(repositorySql, 'migrations', name), join(dir, 'migrations', name));
      await run();
    };
    await install('20261222002511_activity_best_efforts.sql');
    expect(await upgrade.query('select 1 from app.activity_best_efforts')).toEqual([]);
    await upgrade.query(`update app.activity_streams set best_efforts='[{"distanceM":1000,"elapsedS":250}]'
      where activity_id=(select activity_id from app.activity_streams order by activity_id limit 1)`);
    await install('20261222002512_activity_efforts_ready.sql');
    expect(
      await upgrade.query(`select elapsed_s, count(*)::int as rows from app.activity_best_efforts
      group by elapsed_s order by elapsed_s`),
    ).toEqual([
      { elapsed_s: 250, rows: 16 },
      { elapsed_s: 330, rows: 129 * 16 },
    ]);
  } finally {
    await upgrade.drop();
    await rm(dir, { recursive: true, force: true });
  }
});
