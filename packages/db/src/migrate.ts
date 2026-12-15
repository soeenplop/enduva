// The migration runner (ADR-0010 → Migrations and tooling), used locally, in CI and as the one-shot `db-migrate`
// container. Two phases under one advisory lock:
//
//   1. Bootstrap, as the container's superuser: creates the database if it is missing and runs db/bootstrap.sql (roles,
//      passwords, schemas, extensions).
//   0. Gate (production): before anything is written, the ledger must start with exactly the baseline the deploy's
//      receipt was verified against, and the files must be exactly the receipt's migration set (MigrationGate).
//   2. Migrate, as `enduva_migrator`: applies every file of db/migrations the database doesn't have yet, in name order,
//      each in one transaction together with its row in the ledger `enduva_migrations.applied`, so ledger and schema
//      never disagree. Each file starts as `enduva_owner`; one that creates another owner's objects switches itself.
//
// Self-contained (Node and `pg` only): packages/db/scripts/db.mjs runs this file directly, without a build.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import pg from 'pg';

/** The login roles whose passwords the bootstrap sets on every run. */
export const loginRoles = [
  'enduva_migrator',
  'enduva_api_login',
  'enduva_worker_login',
  'food_catalog_app',
  'enduva_backup',
] as const;
export type LoginRole = (typeof loginRoles)[number];

export interface MigrateOptions {
  /** The application database as the superuser, e.g. `postgresql://postgres:…@postgres:5432/enduva`. */
  readonly adminUrl: string;
  readonly passwords: Readonly<Record<LoginRole, string>>;
  /** The directory with `bootstrap.sql` and `migrations/` (db/ in the repository). */
  readonly sqlDir: string;
  /** The deploy's receipt gate. Without it (local development, CI) the runner checks only the ledger itself. */
  readonly gate?: MigrationGate;
  readonly log?: (message: string) => void;
}

/**
 * What the production receipt was verified with (ADR-0010 → Production gate), rendered into the compose file by the
 * deploy. The database's ledger must start with `baseline`; what follows must be a prefix of the remaining files, which
 * the runner checks anyway. A re-run after a failure in the middle therefore continues where it stopped.
 */
export interface MigrationGate {
  /** The applied history the candidate was verified against, in order. Empty for the first deployment. */
  readonly baseline: readonly Pick<AppliedMigration, 'version' | 'sha256'>[];
  /** The candidate's migration set: file name → SHA-256. */
  readonly migrations: Readonly<Record<string, string>>;
}

export interface MigrationFile {
  /** The file name's timestamp, `YYYYMMDDHHMMSS`. */
  readonly version: string;
  readonly name: string;
  readonly sha256: string;
  readonly sql: string;
}

export type AppliedMigration = Pick<MigrationFile, 'version' | 'name' | 'sha256'>;

/** A migration set or ledger the runner refuses to work with. Its message holds file names only, never a secret. */
export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

const RUN_LOCK = 7_301_015;
const FILE_NAME = /^(\d{14})_([a-z0-9_]+)\.sql$/;

/** The migration files in name order. Rejects a misnamed `.sql` file and two files with the same version. */
export async function readMigrations(sqlDir: string): Promise<MigrationFile[]> {
  const dir = join(sqlDir, 'migrations');
  const names = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
  const files: MigrationFile[] = [];
  for (const file of names) {
    const match = FILE_NAME.exec(file);
    if (match === null) throw new MigrationError(`${file} is not named <YYYYMMDDHHMMSS>_<name>.sql`);
    if (files.at(-1)?.version === match[1]) throw new MigrationError(`${file} has the version of the file before it`);
    const sql = await readFile(join(dir, file), 'utf8');
    const sha256 = createHash('sha256').update(sql).digest('hex');
    files.push({ version: match[1]!, name: match[2]!, sha256, sql });
  }
  return files;
}

/**
 * The files still to apply. The ledger must be exactly the first files of the set, unchanged: an applied file that is
 * missing or edited, or a new file older than an applied one (re-stamp it), is refused before anything is written.
 */
export function pendingMigrations(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
): MigrationFile[] {
  for (const [index, row] of applied.entries()) {
    const file = files[index];
    if (file?.version === row.version) {
      if (file.sha256 !== row.sha256)
        throw new MigrationError(`${row.version}_${row.name}.sql was changed after it was applied`);
    } else if (file !== undefined && file.version < row.version) {
      throw new MigrationError(`${file.version}_${file.name}.sql is older than an applied migration: re-stamp it`);
    } else {
      throw new MigrationError(`The database has ${row.version}_${row.name}.sql, which is not in this migration set`);
    }
  }
  return files.slice(applied.length);
}

/** Refuses a run the deploy's receipt doesn't cover. Throws a MigrationError naming the first problem. */
export function checkGate(
  files: readonly MigrationFile[],
  applied: readonly AppliedMigration[],
  gate: MigrationGate,
): void {
  const set = Object.fromEntries(files.map((file) => [`${file.version}_${file.name}.sql`, file.sha256]));
  const sameSet =
    Object.keys(set).length === Object.keys(gate.migrations).length &&
    Object.entries(set).every(([file, sha256]) => gate.migrations[file] === sha256);
  if (!sameSet) throw new MigrationError('The migration files differ from the receipt: deploy the verified image');
  for (const [index, expected] of gate.baseline.entries()) {
    const row = applied[index];
    if (row === undefined)
      throw new MigrationError(`The database is behind the receipt's baseline: ${expected.version} is not applied`);
    if (row.version !== expected.version || row.sha256 !== expected.sha256)
      throw new MigrationError(`The database differs from the receipt's baseline at ${row.version}: re-verify`);
  }
}

/** Parses a gate as the deploy renders it (JSON). Throws a MigrationError if it isn't one. */
export function parseGate(json: string): MigrationGate {
  const hex = /^[0-9a-f]{64}$/;
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new MigrationError('The migration gate is not JSON');
  }
  const { baseline, migrations } = (value ?? {}) as Partial<Record<keyof MigrationGate, unknown>>;
  const validBaseline =
    Array.isArray(baseline) &&
    baseline.every(
      (row: unknown) =>
        typeof row === 'object' &&
        row !== null &&
        /^\d{14}$/.test(String((row as { version?: unknown }).version)) &&
        hex.test(String((row as { sha256?: unknown }).sha256)),
    );
  const validSet =
    typeof migrations === 'object' &&
    migrations !== null &&
    !Array.isArray(migrations) &&
    Object.entries(migrations).every(([file, sha256]) => FILE_NAME.test(file) && hex.test(String(sha256)));
  if (!validBaseline || !validSet) throw new MigrationError('The migration gate has no valid baseline and set');
  return {
    baseline: (baseline as { version: string; sha256: string }[]).map(({ version, sha256 }) => ({ version, sha256 })),
    migrations: migrations as Record<string, string>,
  };
}

/** Bootstraps and migrates the database. Resolves to the files it applied; running it again applies none. */
export async function migrateDatabase({
  adminUrl,
  passwords,
  sqlDir,
  gate,
  log = () => undefined,
}: MigrateOptions): Promise<AppliedMigration[]> {
  const files = await readMigrations(sqlDir);
  await createDatabase(adminUrl);
  // Held by this connection until the run ends, so two runs take turns.
  const admin = await connect(adminUrl);
  try {
    await admin.query('select pg_advisory_lock($1)', [RUN_LOCK]);
    const before = await readLedger(admin);
    // One line a deploy can take as its baseline when the API can't report it (docs/runbooks/deploy.md).
    log(`ledger ${JSON.stringify(before.map(({ version, sha256 }) => ({ version, sha256 })))}`);
    if (gate !== undefined) {
      checkGate(files, before, gate);
      log(`gate passed: baseline of ${gate.baseline.length}, ${files.length} files`);
    }
    await bootstrap(admin, await readFile(join(sqlDir, 'bootstrap.sql'), 'utf8'), passwords);
    log('bootstrapped');
    const migrator = await connect(urlAs(adminUrl, 'enduva_migrator', passwords.enduva_migrator));
    try {
      const { rows } = await migrator.query<AppliedMigration>(
        'select version, name, sha256 from enduva_migrations.applied order by version',
      );
      log(`${rows.length} migrations applied${rows.length === 0 ? '' : `, the last is ${rows.at(-1)!.version}`}`);
      const pending = pendingMigrations(files, rows);
      for (const file of pending) {
        await apply(migrator, file);
        log(`applied ${file.version}_${file.name}`);
      }
      return pending.map(({ version, name, sha256 }) => ({ version, name, sha256 }));
    } finally {
      await migrator.end();
    }
  } finally {
    await admin.end();
  }
}

/** The ledger as the superuser sees it before bootstrap; empty on a new database. */
async function readLedger(client: pg.Client): Promise<AppliedMigration[]> {
  const { rows } = await client.query<{ exists: boolean }>(
    "select to_regclass('enduva_migrations.applied') is not null as exists",
  );
  if (rows[0]?.exists !== true) return [];
  const ledger = await client.query<AppliedMigration>(
    'select version, name, sha256 from enduva_migrations.applied order by version',
  );
  return ledger.rows;
}

/**
 * Server logging off for the bootstrap transaction, before any password is sent: no statement, duration or sample log,
 * no failing statement, and no bind parameters (the passwords are parameters of `set_config`). Transaction-local, so
 * nothing else changes. Settings the superuser may set.
 */
export const QUIET_LOGGING = [
  "set local log_statement = 'none'",
  'set local log_min_duration_statement = -1',
  'set local log_min_duration_sample = -1',
  'set local log_transaction_sample_rate = 0',
  "set local log_min_error_statement = 'panic'",
  'set local log_parameter_max_length = 0',
  'set local log_parameter_max_length_on_error = 0',
] as const;

/** Runs bootstrap.sql in one transaction, with the passwords as transaction-local settings. */
export async function bootstrap(
  client: Pick<pg.Client, 'query'>,
  sql: string,
  passwords: MigrateOptions['passwords'],
): Promise<void> {
  for (const role of loginRoles)
    if (passwords[role].length < 16) throw new MigrationError(`The password of ${role} needs at least 16 characters`);
  await client.query('begin');
  try {
    for (const statement of QUIET_LOGGING) await client.query(statement);
    for (const role of loginRoles) {
      await client.query('select set_config($1, $2, true)', [`enduva.password.${role}`, passwords[role]]);
    }
    await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  }
}

const TRANSACTION_CONTROL = new Set(['begin', 'start', 'commit', 'end', 'rollback', 'abort', 'savepoint', 'release']);

/**
 * The first keyword of every top-level statement of a SQL text: comments, string literals, quoted identifiers and
 * dollar-quoted bodies are skipped, so a `BEGIN` inside a function body doesn't count. The `END` that closes a
 * `BEGIN ATOMIC` function body is not reported as a statement of its own.
 */
export function statementKeywords(sql: string): string[] {
  const keywords: string[] = [];
  const dollarTag = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;
  let atomic = false;
  let statement = '';
  const finish = () => {
    const text = statement.trim().toLowerCase();
    const first = text.split(/\s+/)[0] ?? '';
    // Inside a `BEGIN ATOMIC` body the statements belong to the function, up to its `END`.
    if (atomic) atomic = first !== 'end';
    else if (first !== '') keywords.push(first);
    if (/\bbegin\s+atomic\b/.test(text)) atomic = true;
    statement = '';
  };
  let i = 0;
  while (i < sql.length) {
    const char = sql[i]!;
    dollarTag.lastIndex = i;
    const dollar = char === '$' && !/[A-Za-z0-9_]$/.test(statement) ? dollarTag.exec(sql) : null;
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
      statement += ' ';
    } else if (sql.startsWith('/*', i)) {
      let depth = 0;
      do {
        const opens = sql.startsWith('/*', i);
        const closes = !opens && sql.startsWith('*/', i);
        depth += opens ? 1 : closes ? -1 : 0;
        i += opens || closes ? 2 : 1;
      } while (depth > 0 && i < sql.length);
      statement += ' ';
    } else if (char === "'" || char === '"') {
      const escapes = char === "'" && /[eE]$/.test(statement);
      i += 1;
      while (i < sql.length) {
        if (escapes && sql[i] === '\\') i += 2;
        else if (sql[i] === char && sql[i + 1] === char) i += 2;
        else if (sql[i] === char) break;
        else i += 1;
      }
      i += 1;
      statement += ' x ';
    } else if (dollar !== null) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      i = end === -1 ? sql.length : end + dollar[0].length;
      statement += ' x ';
    } else if (char === ';') {
      finish();
      i += 1;
    } else {
      statement += char;
      i += 1;
    }
  }
  finish();
  return keywords;
}

async function apply(client: pg.Client, file: MigrationFile): Promise<void> {
  // A COMMIT or ROLLBACK in the file would end the runner's transaction early: what ran before it would stay without
  // its ledger row (or the row without it). Refused before anything runs; the transaction ID check backs it up.
  const control = statementKeywords(file.sql).find((keyword) => TRANSACTION_CONTROL.has(keyword));
  if (control !== undefined)
    throw new MigrationError(`${file.version}_${file.name}.sql controls the transaction (${control.toUpperCase()})`);
  await client.query('begin');
  try {
    const before = await transactionId(client);
    await client.query('set local role enduva_owner');
    await client.query(file.sql);
    if ((await transactionId(client)) !== before) throw new Error("the file left the runner's transaction");
    await client.query('reset role');
    await client.query('insert into enduva_migrations.applied (version, name, sha256) values ($1, $2, $3)', [
      file.version,
      file.name,
      file.sha256,
    ]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw new MigrationError(`${file.version}_${file.name}.sql failed: ${(error as Error).message}`, { cause: error });
  }
}

async function transactionId(client: pg.Client): Promise<string> {
  const { rows } = await client.query<{ id: string }>('select pg_current_xact_id()::text as id');
  return rows[0]!.id;
}

/** Creates the application database through the server's `postgres` database if it doesn't exist yet. */
async function createDatabase(adminUrl: string): Promise<void> {
  const url = new URL(adminUrl);
  const name = decodeURIComponent(url.pathname.slice(1));
  url.pathname = '/postgres';
  const client = await connect(url.href);
  try {
    const { rowCount } = await client.query('select from pg_database where datname = $1', [name]);
    if (rowCount === 0) await client.query(`create database ${pg.escapeIdentifier(name)}`);
  } catch (error) {
    // Another run created it meanwhile.
    if (!['42P04', '23505'].includes((error as { code?: string }).code ?? '')) throw error;
  } finally {
    await client.end();
  }
}

/** The same database as another login. */
export function urlAs(adminUrl: string, user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = encodeURIComponent(password);
  return url.href;
}

async function connect(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString, application_name: 'enduva-db-migrate' });
  await client.connect();
  return client;
}
