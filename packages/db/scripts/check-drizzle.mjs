// Fails when src/schema and the snapshots in db/migrations/meta disagree: someone changed the schema without
// `pnpm db:generate`, or two branches generated from the same snapshot. Needs no database and changes no file. That the
// migrations really create what the schema describes is test/integration/drizzle-schema.test.ts.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const migrations = fileURLToPath(new URL('../../../db/migrations', import.meta.url));
const drizzleKit = (...args) =>
  execFileSync('pnpm', ['exec', 'drizzle-kit', ...args], { cwd: packageDir, stdio: 'inherit' });

drizzleKit('check', '--config', 'drizzle.config.mjs');

const copy = mkdtempSync(join(tmpdir(), 'enduva-drizzle-'));
try {
  cpSync(migrations, copy, { recursive: true });
  const before = readdirSync(copy);
  drizzleKit(
    ...['generate', '--dialect', 'postgresql', '--schema', './src/schema/index.ts'],
    ...['--out', relative(packageDir, copy), '--prefix', 'supabase', '--name', 'missing'],
  );
  const added = readdirSync(copy).filter((file) => !before.includes(file));
  if (added.length > 0) {
    console.error('The Drizzle schema has changes without a migration. Run `pnpm --filter @enduva/db db:generate`:\n');
    for (const file of added) console.error(readFileSync(join(copy, file), 'utf8'));
    process.exitCode = 1;
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
