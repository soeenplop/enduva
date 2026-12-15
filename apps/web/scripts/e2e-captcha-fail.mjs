// Runs `e2e/captcha-rejection.test.ts` (#145) against a local Supabase Auth stack configured with Cloudflare's
// documented always-fail Turnstile test secret, without altering `supabase/config.toml` (which keeps the always-pass
// secret for normal local development and `pnpm test:e2e`).
//
// Modes:
//   default (local):       starts an isolated Auth-only stack on a free port block so a developer's running `enduva`
//                          stack on 54321..54329 is untouched, runs the test, and removes the stack + volume on exit.
//   --replace-running (CI): stops the repository's running `enduva` stack first (keeping its database volume so
//                          Postgres skips init/migrations), starts the always-fail stack sequentially on the default
//                          ports so two Supabase stacks never share port 54322, runs the test, and stops on exit.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ALWAYS_PASS_SECRET = '1x0000000000000000000000000000000AA';
const ALWAYS_FAIL_SECRET = '2x0000000000000000000000000000000AA';
const EXCLUDED_SERVICES =
  'studio,imgproxy,edge-runtime,logflare,vector,realtime,postgres-meta,storage-api,postgrest,supavisor';

const appDir = join(import.meta.dirname, '..');
const repoRoot = join(appDir, '..', '..');

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const unknown = args.filter((arg) => arg !== '--replace-running');
if (unknown.length > 0) {
  console.error(`Unknown argument(s): ${unknown.join(' ')} (expected [--replace-running])`);
  process.exit(2);
}
const replaceRunning = args.includes('--replace-running');

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function findFreePortBlock() {
  for (let base = 56_320; base <= 62_320; base += 1000) {
    const checks = await Promise.all(Array.from({ length: 10 }, (_, offset) => isPortFree(base + offset)));
    if (checks.every(Boolean)) return base;
  }
  throw new Error('No free 10-port block found between 56320 and 62329 for the isolated Supabase Auth stack');
}

function replaceOnce(source, target, replacement, label) {
  if (!source.includes(target)) {
    throw new Error(`Expected ${label} (${target}) in supabase/config.toml`);
  }
  return source.replace(target, replacement);
}

if (!existsSync(join(repoRoot, 'supabase', 'signing_keys.json'))) {
  execFileSync(process.execPath, [join(repoRoot, 'packages', 'db', 'scripts', 'ensure-signing-key.mjs')], {
    stdio: 'inherit',
  });
}

/** `value` as one POSIX shell word, so a printed command works with spaces or quotes in a path. */
const shellQuote = (value) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

const workdir = mkdtempSync(join(tmpdir(), 'enduva-captcha-fail-'));
const supabaseDir = join(workdir, 'supabase');
mkdirSync(join(supabaseDir, 'migrations'), { recursive: true });
for (const entry of ['templates', 'signing_keys.json']) {
  cpSync(join(repoRoot, 'supabase', entry), join(supabaseDir, entry), { recursive: true });
}

function replacePatternOnce(source, pattern, replacement, label) {
  if (!pattern.test(source)) {
    throw new Error(`Expected ${label} in supabase/config.toml`);
  }
  return source.replace(pattern, replacement);
}

let config = readFileSync(join(repoRoot, 'supabase', 'config.toml'), 'utf8');
config = replaceOnce(
  config,
  `secret = "${ALWAYS_PASS_SECRET}"`,
  `secret = "${ALWAYS_FAIL_SECRET}"`,
  'Turnstile always-pass test secret',
);
// Auth creates its own `auth` schema; migrations are off in the repository config already (ADR-0010), and disabling
// seeds avoids checking seed globs.
config = replacePatternOnce(
  config,
  /(\[db\.migrations\](?:\r?\n#.*)*\r?\n)enabled = (?:true|false)/,
  '$1enabled = false',
  '[db.migrations] enabled',
);
config = replacePatternOnce(
  config,
  /(\[db\.seed\](?:\r?\n#.*)*\r?\n)enabled = true/,
  '$1enabled = false',
  '[db.seed] enabled = true',
);
config = replacePatternOnce(config, /^sql_paths = \[.*\]$/m, 'sql_paths = []', '[db.seed] sql_paths');

if (!replaceRunning) {
  const base = await findFreePortBlock();
  config = replaceOnce(
    config,
    'project_id = "enduva"',
    `project_id = "enduva-captcha-fail-${String(process.pid)}"`,
    'project_id',
  );
  for (const [from, to] of [
    ['port = 54321', `port = ${String(base + 1)}`],
    ['port = 54322', `port = ${String(base + 2)}`],
    ['shadow_port = 54320', `shadow_port = ${String(base)}`],
    ['port = 54329', `port = ${String(base + 9)}`],
    ['port = 54323', `port = ${String(base + 3)}`],
    ['port = 54324', `port = ${String(base + 4)}`],
    ['port = 54327', `port = ${String(base + 7)}`],
    ['inspector_port = 8083', `inspector_port = ${String(base + 8)}`],
  ]) {
    config = replaceOnce(config, from, to, from);
  }
}
writeFileSync(join(supabaseDir, 'config.toml'), config);

// Ignore signals in the parent while children run synchronously so `finally` always stops the temporary containers.
let interruptedSignal = null;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    interruptedSignal = sig;
  });
}

let attemptedStart = false;
let exitCode = 1;
try {
  const stopExisting = replaceRunning
    ? spawnSync('supabase', ['stop', '--workdir', repoRoot], { stdio: 'inherit' })
    : { status: 0 };
  if (stopExisting.status !== 0) {
    exitCode = stopExisting.status ?? 1;
  } else {
    attemptedStart = true;
    const start = spawnSync('supabase', ['start', '--workdir', workdir, '--exclude', EXCLUDED_SERVICES], {
      stdio: 'inherit',
    });
    if (start.status !== 0) {
      exitCode = start.status ?? 1;
    } else {
      const vitest = spawnSync(
        join(appDir, 'node_modules', '.bin', 'vitest'),
        ['run', '--config', 'vitest.e2e.config.mjs'],
        {
          cwd: appDir,
          env: { ...process.env, ENDUVA_E2E_CAPTCHA_FAIL: '1', ENDUVA_SUPABASE_WORKDIR: workdir },
          stdio: 'inherit',
        },
      );
      exitCode = vitest.status ?? 1;
    }
  }
} finally {
  let stopped = true;
  if (attemptedStart) {
    const stopArgs = ['stop', ...(replaceRunning ? [] : ['--no-backup']), '--workdir', workdir];
    const stop = spawnSync('supabase', stopArgs, { stdio: 'inherit' });
    stopped = stop.status === 0;
    if (!stopped) {
      // Keep the temporary config: its project id is what finds the remaining containers and volumes.
      console.error(
        `supabase stop failed (${stop.error?.message ?? `exit ${stop.status ?? stop.signal}`}); ` +
          `clean up with: supabase ${stopArgs.map(shellQuote).join(' ')} && rm -rf ${shellQuote(workdir)}`,
      );
      if (exitCode === 0) exitCode = stop.status || 1;
    }
  }
  if (stopped) rmSync(workdir, { recursive: true, force: true });
}

process.exit(interruptedSignal !== null && exitCode === 0 ? 130 : exitCode);
