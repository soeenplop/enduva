// Receipt gate for production writes (06-deployment.md, "Production requires a receipt"; ADR-0010 → Production gate).
// The production deploy job runs it under the production lock, before anything changes. It allows the deploy only if
// a production receipt exists for exactly this SHA and its image digests and migration set match the candidate. The
// database itself is not reachable from the pipeline: `db-migrate` checks there, before any write, that the applied
// history starts with the receipt's baseline (deploy/scripts/deploy.sh renders it into the compose file).
//
// Receipt (written by the isolated candidate verifier):
//   { "kind": "production", "result": "passed", "sha": "<commit>",
//     "digests": { "api": "sha256:…", … },          image digests that were tested
//     "migrations": { "<file>.sql": "<sha256>", … }, migration files of the SHA (see migrationSet)
//     "baseline": [{ "version": "…", "sha256": "…" }, …] }  applied production history it was verified against
//
// Usage: node tools/receipt-gate.mjs --receipt <file> --sha <commit> --digests <json file>
//        node tools/receipt-gate.mjs --write <file> --sha <commit> --digests <json file> --baseline <json file>
//          (the isolated verifier, deploy/scripts/verify-candidate.sh, after it passed: writes the receipt;
//          --baseline: the applied history as `GET /v1/health/migrations` reports it, `[]` before the first deploy)
//        node tools/receipt-gate.mjs --gate --baseline <json file>
//          (prints db-migrate's gate for this checkout, as deploy/scripts/deploy.sh renders it from a receipt)
//        node tools/receipt-gate.mjs --self-test
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const MIGRATIONS_DIR = new URL('../db/migrations/', import.meta.url).pathname;

/** Migration files of a checkout and the SHA-256 of their contents, by file name. */
export function migrationSet(dir = MIGRATIONS_DIR) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql'));
  return Object.fromEntries(
    files.sort().map((f) => [
      f,
      createHash('sha256')
        .update(readFileSync(join(dir, f)))
        .digest('hex'),
    ]),
  );
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));

/** The images every deploy ships (deploy/compose.production.yaml). */
const IMAGES = ['api', 'landing', 'tiles', 'web'];
const IMAGE_LIST = IMAGES.join(', ');

/** A map of exactly the deployed images → `sha256:<64 hex>`. */
const pinned = (d) =>
  d !== null &&
  typeof d === 'object' &&
  same(Object.keys(d).sort(), IMAGES) &&
  Object.values(d).every((v) => /^sha256:[0-9a-f]{64}$/.test(v));

/**
 * The baseline as `[{ version, sha256 }]`, every entry one of the candidate's files with the same content, in order and
 * from the first file on. Undefined if it is anything else.
 */
export function validBaseline(baseline, migrations) {
  if (!Array.isArray(baseline)) return undefined;
  const files = Object.entries(migrations ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const ok = baseline.every((entry, index) => {
    const [file, sha256] = files[index] ?? [];
    return (
      entry !== null &&
      typeof entry === 'object' &&
      file?.startsWith(`${entry.version}_`) === true &&
      entry.sha256 === sha256
    );
  });
  return ok ? baseline.map(({ version, sha256 }) => ({ version, sha256 })) : undefined;
}

/** The production receipt the isolated verifier writes once the candidate passed against `baseline`. */
export function receiptFor({ sha, digests, migrations, baseline }) {
  return { kind: 'production', result: 'passed', sha, digests, migrations, baseline };
}

/** Every reason to refuse the production write; empty means the receipt authorises it. */
export function judge({ receipt, sha, digests, migrations }) {
  if (receipt === undefined) return ['no receipt for this SHA'];
  const problems = [];
  if (receipt.kind !== 'production') problems.push(`receipt kind is ${receipt.kind}, only a production receipt counts`);
  if (receipt.result !== 'passed') problems.push(`receipt result is ${receipt.result}, not passed`);
  if (receipt.sha !== sha) problems.push(`receipt is for ${receipt.sha}, not ${sha}`);
  if (!pinned(digests)) problems.push(`candidate image digests are not exactly ${IMAGE_LIST} as sha256 digests`);
  if (!pinned(receipt.digests)) problems.push(`receipt image digests are not exactly ${IMAGE_LIST} as sha256 digests`);
  if (!same(sorted(receipt.digests), sorted(digests))) problems.push('image digests differ from the receipt');
  if (!same(sorted(receipt.migrations), sorted(migrations))) problems.push('migration set differs from the receipt');
  if (validBaseline(receipt.baseline, migrations) === undefined) {
    problems.push('receipt baseline is not a prefix of the migration set: re-verify this SHA in isolation');
  }
  return problems;
}

function main() {
  const { values } = parseArgs({
    options: {
      receipt: { type: 'string' },
      write: { type: 'string' },
      sha: { type: 'string' },
      digests: { type: 'string' },
      baseline: { type: 'string' },
      gate: { type: 'boolean' },
    },
  });
  const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
  if (values.gate) {
    if (!values.baseline) throw new Error('--baseline is required');
    const migrations = migrationSet();
    const baseline = validBaseline(readJson(values.baseline), migrations);
    if (baseline === undefined) throw new Error('--baseline is not a prefix of the migration set of this checkout');
    console.log(JSON.stringify({ baseline, migrations }));
    return;
  }
  const required = values.write ? ['write', 'sha', 'digests', 'baseline'] : ['receipt', 'sha', 'digests'];
  for (const name of required) {
    if (!values[name]) throw new Error(`--${name} is required`);
  }
  const digests = readJson(values.digests);
  if (values.write) {
    if (!pinned(digests)) throw new Error(`--digests must map exactly ${IMAGE_LIST} to sha256 digests`);
    const migrations = migrationSet();
    const baseline = validBaseline(readJson(values.baseline), migrations);
    if (baseline === undefined) throw new Error('--baseline is not a prefix of the migration set of this checkout');
    const receipt = receiptFor({ sha: values.sha, digests, migrations, baseline });
    writeFileSync(values.write, `${JSON.stringify(receipt, null, 2)}\n`);
    console.log(`Production receipt for ${values.sha} written to ${values.write}.`);
    return;
  }
  const problems = judge({
    receipt: existsSync(values.receipt) ? readJson(values.receipt) : undefined,
    sha: values.sha,
    digests,
    migrations: migrationSet(),
  });
  if (problems.length > 0) {
    for (const p of problems) console.error(`::error::receipt gate: ${p}`);
    console.error('Refusing to write to production.');
    process.exit(1);
  }
  console.log(`Receipt gate passed for ${values.sha}.`);
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'receipt-gate-'));
  writeFileSync(join(dir, '001_a.sql'), 'select 1;');
  writeFileSync(join(dir, '002_b.sql'), 'select 2;');
  const migrations = migrationSet(dir);
  const first = { version: '001', sha256: migrations['001_a.sql'] };
  const sha = 'a'.repeat(40);
  const [d1, d2, d3, d4] = ['1', '2', '3', '4'].map((c) => `sha256:${c.repeat(64)}`);
  const digests = { api: d1, web: d2, landing: d3, tiles: d4 };
  const receipt = receiptFor({ sha, digests, migrations, baseline: [first] });
  const ok = { receipt, sha, digests, migrations };
  const cases = [
    ['valid receipt', ok, null],
    ['digests in another key order', { ...ok, digests: { tiles: d4, landing: d3, web: d2, api: d1 } }, null],
    ['missing receipt', { ...ok, receipt: undefined }, 'no receipt'],
    ['staging receipt', { ...ok, receipt: { ...receipt, kind: 'staging' } }, 'only a production receipt'],
    ['failed receipt', { ...ok, receipt: { ...receipt, result: 'failed' } }, 'not passed'],
    ['other SHA', { ...ok, sha: 'b'.repeat(40) }, 'not bbbb'],
    ['other digest', { ...ok, digests: { ...digests, web: d1 } }, 'image digests'],
    [
      'incomplete digest map',
      { ...ok, digests: { api: d1, web: d2 }, receipt: { ...receipt, digests: { api: d1, web: d2 } } },
      'candidate image digests',
    ],
    ['no candidate digests', { ...ok, digests: {}, receipt: { ...receipt, digests: {} } }, 'candidate image digests'],
    ['receipt without digests', { ...ok, receipt: { ...receipt, digests: undefined } }, 'receipt image digests'],
    [
      'tag instead of digest',
      { ...ok, digests: { api: 'latest' }, receipt: { ...receipt, digests: { api: 'latest' } } },
      'candidate image digests',
    ],
    ['added migration', { ...ok, migrations: { ...migrations, '003_c.sql': 'x' } }, 'migration set'],
    ['edited migration', { ...ok, migrations: { ...migrations, '002_b.sql': 'x' } }, 'migration set'],
    ['empty baseline (first deploy)', { ...ok, receipt: { ...receipt, baseline: [] } }, null],
    [
      'baseline of an edited file',
      { ...ok, receipt: { ...receipt, baseline: [{ ...first, sha256: 'x' }] } },
      're-verify',
    ],
    [
      'baseline not from the first file',
      { ...ok, receipt: { ...receipt, baseline: [{ version: '002' }] } },
      're-verify',
    ],
    ['baseline missing', { ...ok, receipt: { ...receipt, baseline: undefined } }, 're-verify'],
  ];
  let failed = 0;
  for (const [name, input, expected] of cases) {
    const problems = judge(input);
    const pass = expected === null ? problems.length === 0 : problems.some((p) => p.includes(expected));
    if (!pass) failed += 1;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : `: ${JSON.stringify(problems)}`}`);
  }
  if (failed > 0) process.exit(1);
  console.log('receipt-gate self-test passed.');
}

if (process.argv.includes('--self-test')) selfTest();
else main();
