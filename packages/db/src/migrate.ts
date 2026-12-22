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
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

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
  // Under the gate the database must exist already (production compose creates it): the run writes nothing before the
  // gate passed.
  if (gate === undefined) await createDatabase(adminUrl);
  // Held by this connection until the run ends, so two runs take turns.
  const admin = await connect(adminUrl);
  try {
    // A blocking lock request retains a snapshot that can itself block CREATE INDEX CONCURRENTLY.
    while (
      !(await admin.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [RUN_LOCK])).rows[0]!.locked
    )
      await delay(100);
    const before = await readLedger(admin);
    // One line a deploy can take as its baseline when the API can't report it (docs/runbooks/deploy.md).
    log(`ledger ${JSON.stringify(before.map(({ version, sha256 }) => ({ version, sha256 })))}`);
    if (gate !== undefined) {
      checkGate(files, before, gate);
      log(`gate passed: baseline of ${gate.baseline.length}, ${files.length} files`);
    }
    // The whole ledger, not only the baseline, before bootstrap writes anything: an unknown, edited or out-of-order
    // row stops the run with the database unchanged.
    pendingMigrations(files, before);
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
        if (file.version === '20261222002511') await prepareStreamIndex(migrator);
        if (file.version === '20261222002512') await backfillActivityEfforts(migrator);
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
 * Server logging off for the bootstrap transaction: no statement, duration or sample log, no failing statement, no
 * bind parameters, and no auto_explain plans with their parameters (a placeholder setting if the module isn't
 * loaded). Transaction-local, so nothing else changes. Settings the superuser may set. The runner never sends a
 * plaintext password anyway (scramVerifier), so this keeps even the verifiers out of the log.
 */
export const QUIET_LOGGING = [
  "set local log_statement = 'none'",
  'set local log_min_duration_statement = -1',
  'set local log_min_duration_sample = -1',
  'set local log_transaction_sample_rate = 0',
  "set local log_min_error_statement = 'panic'",
  'set local log_parameter_max_length = 0',
  'set local log_parameter_max_length_on_error = 0',
  'set local auto_explain.log_min_duration = -1',
  'set local auto_explain.log_parameter_max_length = 0',
] as const;

/**
 * The SCRAM-SHA-256 verifier PostgreSQL stores for a password (RFC 5802, RFC 7677; the format of `pg_authid`), so
 * `alter role … password '<verifier>'` sets the password without the password ever reaching the server. The
 * passwords are printable ASCII, which SASLprep leaves as it is.
 */
export function scramVerifier(password: string, salt: Buffer = randomBytes(16), iterations = 4096): string {
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (key: Buffer, text: string) => createHmac('sha256', key).update(text).digest();
  const storedKey = createHash('sha256').update(hmac(salted, 'Client Key')).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

/** Runs bootstrap.sql in one transaction, with the passwords' verifiers as transaction-local settings. */
export async function bootstrap(
  client: Pick<pg.Client, 'query'>,
  sql: string,
  passwords: MigrateOptions['passwords'],
): Promise<void> {
  for (const role of loginRoles) {
    if (passwords[role].length < 16) throw new MigrationError(`The password of ${role} needs at least 16 characters`);
    if (!/^[\x20-\x7e]+$/.test(passwords[role]))
      throw new MigrationError(`The password of ${role} may only contain printable ASCII characters`);
  }
  await client.query('begin');
  try {
    for (const statement of QUIET_LOGGING) await client.query(statement);
    for (const role of loginRoles) {
      await client.query('select set_config($1, $2, true)', [
        `enduva.verifier.${role}`,
        scramVerifier(passwords[role]),
      ]);
    }
    await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  }
}

/** A top-level statement of a SQL text: its source text and its unquoted words, lower case, in order. */
export interface SqlStatement {
  readonly text: string;
  /** Empty for a fragment without words, such as `)`: it is sent all the same, and PostgreSQL rejects it. */
  readonly words: readonly string[];
}

// PostgreSQL's lexer (src/backend/parser/scan.l): identifier characters include every byte from 0x80 up; a `--`
// comment ends at a carriage return or a line feed.
const WORD_START = /[A-Za-z_\u0080-￿]/;
const WORD_PART = /[A-Za-z0-9_$\u0080-￿]/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/y;

/**
 * Splits a SQL text into its top-level statements the way PostgreSQL's lexer does: comments (`--` up to a carriage
 * return or line feed, nested block comments), string constants (`E'…'` with backslash escapes), quoted identifiers
 * and dollar-quoted bodies never end a statement and contribute no words. Statements without words (only comments)
 * are dropped. An unterminated comment, string, identifier or dollar quote throws.
 */
export function splitStatements(sql: string): SqlStatement[] {
  const statements: SqlStatement[] = [];
  let start = 0;
  let words: string[] = [];
  // Anything but whitespace and comments: such a fragment is always sent, even without a word (`);`), so PostgreSQL
  // rejects what it rejects. Nothing but comments and whitespace is ever dropped.
  let tokens = false;
  const finish = (end: number) => {
    if (tokens) statements.push({ text: sql.slice(start, end), words });
    start = end + 1;
    words = [];
    tokens = false;
  };
  const unterminated = (what: string): never => {
    throw new MigrationError(`unterminated ${what}`);
  };
  let i = 0;
  while (i < sql.length) {
    const char = sql[i]!;
    if (sql.startsWith('--', i)) {
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i += 1;
    } else if (sql.startsWith('/*', i)) {
      let depth = 0;
      do {
        if (i >= sql.length) unterminated('block comment');
        const opens = sql.startsWith('/*', i);
        const closes = !opens && sql.startsWith('*/', i);
        depth += opens ? 1 : closes ? -1 : 0;
        i += opens || closes ? 2 : 1;
      } while (depth > 0);
    } else if (char === "'" || char === '"') {
      tokens = true;
      // `E'…'` (a word that is exactly `e` right before the quote) is the only form with backslash escapes.
      const escapes = char === "'" && /^e$/i.test(words.at(-1) ?? '') && /[eE]/.test(sql[i - 1] ?? '');
      for (;;) {
        i += 1;
        for (;;) {
          if (i >= sql.length) unterminated(char === "'" ? 'string' : 'quoted identifier');
          if (escapes && sql[i] === '\\') i += 2;
          else if (sql[i] === char && sql[i + 1] === char) i += 2;
          else if (sql[i] === char) break;
          else i += 1;
        }
        i += 1;
        // A string continued after a line break (`'a'` newline `'b'`) is one constant, in the same escape mode.
        if (char !== "'") break;
        const next = continuedAt(sql, i);
        if (next === undefined) break;
        i = next;
      }
    } else if (char === '$') {
      tokens = true;
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag === undefined) {
        // A parameter (`$1`) or a lone dollar sign.
        i += 1;
        while (i < sql.length && /[0-9]/.test(sql[i]!)) i += 1;
      } else {
        const end = sql.indexOf(tag, i + tag.length);
        if (end === -1) unterminated('dollar quote');
        i = end + tag.length;
      }
    } else if (WORD_START.test(char)) {
      tokens = true;
      const from = i;
      while (i < sql.length && WORD_PART.test(sql[i]!)) i += 1;
      words.push(sql.slice(from, i).toLowerCase());
    } else if (/[0-9]/.test(char)) {
      // Numbers, including `1e5` and `0x1F`, never start a word or a dollar quote.
      tokens = true;
      while (i < sql.length && /[0-9A-Za-z_.]/.test(sql[i]!)) i += 1;
    } else if (char === ';') {
      finish(i);
      i += 1;
    } else {
      if (!/\s/.test(char)) tokens = true;
      i += 1;
    }
  }
  finish(sql.length);
  return statements;
}

// Statements that end, start or split the runner's transaction. PREPARE is refused as a whole (PREPARE TRANSACTION
// ends it; a migration has no use for prepared statements either).
const TRANSACTION_CONTROL = new Set([
  'abort',
  'begin',
  'commit',
  'end',
  'prepare',
  'release',
  'rollback',
  'savepoint',
  'start',
]);

/**
 * Where a string constant that closed just before `from` continues (scan.l's `quotecontinue`): only whitespace and
 * `--` comments, at least one line break among them, then a quote. Returns that quote's index, or undefined. A single
 * forward pass: each comment is consumed to the end of its line, so a quote inside it never counts.
 */
function continuedAt(sql: string, from: number): number | undefined {
  let i = from;
  let lineBreak = false;
  while (i < sql.length) {
    const char = sql[i]!;
    if (char === '\n' || char === '\r') {
      lineBreak = true;
      i += 1;
    } else if (char === ' ' || char === '\t' || char === '\f' || char === '\v') {
      i += 1;
    } else if (sql.startsWith('--', i)) {
      while (i < sql.length && sql[i] !== '\n' && sql[i] !== '\r') i += 1;
    } else {
      break;
    }
  }
  return lineBreak && sql[i] === "'" ? i : undefined;
}

/** Why a migration file can't run inside the runner's transaction, or undefined. */
export function transactionControl(statements: readonly SqlStatement[]): string | undefined {
  for (const { words } of statements) {
    if (TRANSACTION_CONTROL.has(words[0]!)) return words[0]!.toUpperCase();
    // A SQL-standard body (`BEGIN ATOMIC … END`) has `;` inside it; dollar-quoted bodies don't. Refused rather than
    // parsed, so a statement split never depends on recognising one.
    if (words.some((word, index) => word === 'begin' && words[index + 1] === 'atomic'))
      return 'BEGIN ATOMIC (use a dollar-quoted body)';
  }
  return undefined;
}

// CREATE INDEX CONCURRENTLY cannot run in runFile's transaction. The run lock serializes retries,
// including cleanup of an invalid index left by interruption. The FK migration requires this index.
async function prepareStreamIndex(client: pg.Client): Promise<void> {
  await client.query('set role enduva_owner');
  try {
    const { rows } = await client.query<{ indisvalid: boolean }>(
      "select indisvalid from pg_index where indexrelid = to_regclass('app.activity_streams_activity_user_idx')",
    );
    if (rows[0]?.indisvalid === false)
      await client.query('drop index concurrently app.activity_streams_activity_user_idx');
    if (!rows[0]?.indisvalid)
      await client.query(
        'create unique index concurrently activity_streams_activity_user_idx on app.activity_streams (activity_id, user_id)',
      );
  } finally {
    await client.query('reset role');
  }
}

// Temporary grants to the cross-tenant role expire in the readiness migration. Each keyset page
// commits independently. Concurrent inserts behind the cursor already run the trigger.
async function backfillActivityEfforts(client: pg.Client): Promise<void> {
  await client.query('set role enduva_definer');
  try {
    let after: string | undefined;
    for (;;) {
      const page: pg.QueryResult<{ activity_id: string }> = await client.query(
        `select activity_id, app.refresh_activity_efforts(activity_id)
         from (select activity_id from app.activity_streams
               ${after === undefined ? '' : 'where activity_id > $1::uuid'}
               order by activity_id limit 64) s order by activity_id`,
        after === undefined ? [] : [after],
      );
      if (page.rows.length < 64) return;
      after = page.rows.at(-1)!.activity_id;
    }
  } finally {
    await client.query('reset role');
  }
}

async function apply(client: pg.Client, file: MigrationFile): Promise<void> {
  let statements: SqlStatement[];
  try {
    statements = splitStatements(file.sql);
  } catch (error) {
    throw new MigrationError(`${file.version}_${file.name}.sql: ${(error as Error).message}`);
  }
  // A COMMIT or ROLLBACK in the file would end the runner's transaction early: what ran before it would stay without
  // its ledger row. Refused before anything runs; runFile's guards back this up.
  const control = transactionControl(statements);
  if (control !== undefined)
    throw new MigrationError(`${file.version}_${file.name}.sql controls the transaction (${control})`);
  await runFile(client, file, statements);
}

/**
 * Runs a file's statements in one transaction with its ledger row, guarded at run time as well:
 *
 * - the ledger row is written first; its deferred trigger (db/bootstrap.sql) fails any commit before the runner has
 *   marked the file complete, so a COMMIT in the file rolls the file back instead of committing it;
 * - the statements run one by one, and the transaction ID is compared after each, so a statement that ended the
 *   transaction (a ROLLBACK, with or without CHAIN) stops the file before anything after it runs outside the
 *   transaction.
 */
export async function runFile(
  client: pg.Client,
  file: MigrationFile,
  statements: readonly Pick<SqlStatement, 'text'>[],
): Promise<void> {
  await client.query('begin');
  try {
    await client.query('insert into enduva_migrations.applied (version, name, sha256) values ($1, $2, $3)', [
      file.version,
      file.name,
      file.sha256,
    ]);
    const transaction = await transactionId(client);
    await client.query('set local role enduva_owner');
    for (const { text } of statements) {
      await client.query(text);
      if ((await transactionId(client)) !== transaction) throw new Error("the file left the runner's transaction");
    }
    await client.query('reset role');
    await client.query("select set_config('enduva.migration_complete', $1, true)", [file.version]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw new MigrationError(`${file.version}_${file.name}.sql failed: ${(error as Error).message}`, { cause: error });
  }
}

async function transactionId(client: pg.Client): Promise<string | null> {
  const { rows } = await client.query<{ id: string | null }>('select pg_current_xact_id_if_assigned()::text as id');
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
