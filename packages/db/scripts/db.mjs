// The local `db:*` commands (README.md). The application data is in a plain Postgres container (db/compose.yaml);
// Auth and Storage come from the local Supabase stack. LOCAL ONLY: hosted environments run the same migration runner
// (src/migrate.ts) from the API image.
//
// Usage: node scripts/db.mjs <command>
//   start          both stacks, the Storage buckets and the migrations; seeds a new database
//   reset          drops the application database and creates it again: migrations, then seed. Auth keeps its users.
//   reset-auth     resets Auth and Storage to the seeded users and the empty buckets
//   migrate [dir]  applies the migrations that are missing (of another `db/`-like directory: the candidate verifier)
//   seed           loads the seeds into a migrated database
//   supabase       only the Supabase stack (Auth, Mailpit, Storage) and the Storage buckets
//   postgres       like `start`, without the Supabase stack
//   stop           stops both stacks, keeping their data
//   new <name>     creates an empty migration for hand-written SQL
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import pg from 'pg';

import { ensureBuckets } from '../../../tools/storage-buckets.mjs';
import { migrateDatabase } from '../src/migrate.ts';
import { localPasswords, localUrl } from './local.mjs';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const sqlDir = join(root, 'db');
// Auth, Mailpit and Storage behind Kong are what we use.
const unusedServices = 'studio,imgproxy,edge-runtime,logflare,vector,realtime,postgres-meta,postgrest,supavisor';

const commands = {
  async start() {
    await commands.postgres();
    await commands.supabase();
  },
  async supabase() {
    run('node', [fileURLToPath(new URL('ensure-signing-key.mjs', import.meta.url))]);
    run('supabase', ['start', '--workdir', root, '--exclude', unusedServices]);
    await createBuckets();
  },
  seed,
  async reset() {
    await withClient(localUrl('postgres', 'postgres'), (client) =>
      client.query('drop database if exists enduva with (force)'),
    );
    await commands.migrate();
    await seed();
  },
  async 'reset-auth'() {
    run('supabase', ['db', 'reset', '--workdir', root]);
    await createBuckets();
  },
  async migrate(dir = sqlDir) {
    await migrateDatabase({ adminUrl: localUrl(), passwords: localPasswords, sqlDir: dir, log: console.log });
  },
  async postgres() {
    run('docker', ['compose', '--file', join(sqlDir, 'compose.yaml'), 'up', '--detach', '--wait']);
    await commands.migrate();
    const seeded = await withClient(localUrl(), (client) => client.query('select from app.profiles limit 1'));
    if (seeded.rowCount === 0) await seed();
  },
  async stop() {
    run('docker', ['compose', '--file', join(sqlDir, 'compose.yaml'), 'stop']);
    run('supabase', ['stop', '--workdir', root]);
  },
  // Not through drizzle-kit: its snapshot describes the Drizzle schema only, which hand-written SQL doesn't change.
  async new(name = '') {
    if (!/^[a-z0-9_]+$/.test(name)) throw new Error('Usage: pnpm db:new <name>, with a name like add_goal_index');
    const version = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
    const file = join(sqlDir, 'migrations', `${version}_${name}.sql`);
    await writeFile(file, '-- Runs as enduva_owner (db/README.md → Writing a migration).\n', { flag: 'wx' });
    console.log(`Created ${file}`);
  },
};

async function seed() {
  // The catalog fixtures as the login that runs the real imports, so its grants are exercised every time.
  await runFile(localUrl(), 'seed.sql');
  await runFile(localUrl('food_catalog_app'), 'seeds/bls-fixture.sql');
  await runFile(localUrl('food_catalog_app'), 'seeds/off-fixture.sql');
  console.log('seeded');
}

async function runFile(url, file) {
  const sql = await readFile(join(sqlDir, file), 'utf8');
  await withClient(url, (client) => client.query(sql));
}

async function createBuckets() {
  const stdout = execFileSync('supabase', ['status', '--output', 'json', '--workdir', root], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const { API_URL: url, SECRET_KEY: secretKey } = JSON.parse(stdout);
  const changed = await ensureBuckets({ url, secretKey });
  console.log(changed.length === 0 ? 'buckets are up to date' : `buckets created: ${changed.map(({ id }) => id)}`);
}

async function withClient(connectionString, use) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

const [name = '', ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, name)) {
  console.error(`Usage: node scripts/db.mjs <${Object.keys(commands).join('|')}>`);
  process.exit(2);
}
await commands[name](...args);
