import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checkGate, parseGate, pendingMigrations, readMigrations, statementKeywords, urlAs } from '../src/migrate.js';

const file = (version: string, sha256 = `hash-${version}`) => ({ version, name: 'x', sha256, sql: '' });
const row = (version: string, sha256 = `hash-${version}`) => ({ version, name: 'x', sha256 });

describe('pendingMigrations', () => {
  it('returns the files after the applied ones', () => {
    expect(pendingMigrations([file('1'), file('2'), file('3')], [row('1')]).map((f) => f.version)).toEqual(['2', '3']);
    expect(pendingMigrations([file('1')], [row('1')])).toEqual([]);
    expect(pendingMigrations([file('1')], []).map((f) => f.version)).toEqual(['1']);
  });

  it('refuses an applied file that was edited', () => {
    expect(() => pendingMigrations([file('1', 'other')], [row('1')])).toThrow(
      '1_x.sql was changed after it was applied',
    );
  });

  it('refuses a new file older than an applied one', () => {
    expect(() => pendingMigrations([file('1'), file('2'), file('3')], [row('1'), row('3')])).toThrow(
      '2_x.sql is older than an applied migration',
    );
  });

  it('refuses a database that has a migration this set does not know', () => {
    expect(() => pendingMigrations([file('1')], [row('1'), row('2')])).toThrow('not in this migration set');
    expect(() => pendingMigrations([file('1'), file('3')], [row('1'), row('2')])).toThrow('not in this migration set');
  });
});

describe('checkGate', () => {
  const v = (n: number) => `2026010100000${n}`;
  const h = (n: number) => String(n).repeat(64);
  const files = [1, 2, 3].map((n) => ({ version: v(n), name: 'x', sha256: h(n), sql: '' }));
  const set = Object.fromEntries(files.map((f) => [`${f.version}_x.sql`, f.sha256]));
  const ledger = (...ns: number[]) => ns.map((n) => ({ version: v(n), name: 'x', sha256: h(n) }));
  const gate = (...ns: number[]) => ({ baseline: ns.map((n) => ({ version: v(n), sha256: h(n) })), migrations: set });

  it('passes the baseline itself and the baseline followed by applied candidate files (a resumed deploy)', () => {
    expect(() => checkGate(files, [], gate())).not.toThrow();
    expect(() => checkGate(files, ledger(1), gate(1))).not.toThrow();
    expect(() => checkGate(files, ledger(1, 2), gate(1))).not.toThrow();
  });

  it('refuses a database behind or beside the baseline', () => {
    expect(() => checkGate(files, [], gate(1))).toThrow('behind the receipt');
    expect(() => checkGate(files, [{ ...ledger(1)[0]!, sha256: h(9) }], gate(1))).toThrow('differs from the receipt');
    expect(() => checkGate(files, ledger(2), gate(1))).toThrow('differs from the receipt');
  });

  it('refuses files other than the receipt set', () => {
    expect(() => checkGate(files.slice(0, 2), [], gate())).toThrow('files differ from the receipt');
    expect(() => checkGate([...files.slice(0, 2), { ...files[2]!, sha256: h(9) }], [], gate())).toThrow(
      'files differ from the receipt',
    );
  });
});

describe('parseGate', () => {
  const sha = 'a'.repeat(64);
  it('reads the rendered JSON and refuses anything else', () => {
    const json = JSON.stringify({
      baseline: [{ version: '20260101000001', sha256: sha }],
      migrations: { '20260101000001_x.sql': sha },
    });
    expect(parseGate(json).baseline).toEqual([{ version: '20260101000001', sha256: sha }]);
    expect(() => parseGate('{')).toThrow('not JSON');
    expect(() => parseGate('{"baseline":[],"migrations":{"x.sql":"y"}}')).toThrow('no valid baseline');
    expect(() => parseGate('{"baseline":[{"version":"1"}],"migrations":{}}')).toThrow('no valid baseline');
    expect(() => parseGate('null')).toThrow('no valid baseline');
  });
});

describe('statementKeywords', () => {
  it('names the first keyword of each top-level statement only', () => {
    const sql = `
      -- commit; in a comment
      /* rollback; /* nested */ still a comment; */
      create table app.t (note text default 'it''s; commit;', "end;" int);
      do $$ begin perform 1; end $$;
      create function app.f() returns text language plpgsql as $body$ begin return 'x;'; end $body$;
      select E'\\'; commit;', $1;
      create function app.g() returns int language sql begin atomic select 1; select 2; end;
      COMMIT;
      End;`;
    expect(statementKeywords(sql)).toEqual(['create', 'do', 'create', 'select', 'create', 'commit', 'end']);
  });

  it('reads the baseline in well under a second', async () => {
    const started = performance.now();
    const files = await readMigrations(new URL('../../../db', import.meta.url).pathname);
    const keywords = files.flatMap((f) => statementKeywords(f.sql));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(keywords.filter((k) => ['begin', 'commit', 'end', 'rollback', 'savepoint'].includes(k))).toEqual([]);
  });
});

describe('readMigrations', () => {
  let dir: string;
  const write = (name: string, sql = 'select 1;') => writeFile(join(dir, 'migrations', name), sql);
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'enduva-migrations-'));
    await mkdir(join(dir, 'migrations', 'meta'), { recursive: true });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('reads the files in name order with their SHA-256, and nothing but .sql files', async () => {
    await write('20260102000000_second.sql');
    await write('20260101000000_first.sql', '');
    await write('README.md');
    const files = await readMigrations(dir);
    expect(files.map(({ version, name }) => [version, name])).toEqual([
      ['20260101000000', 'first'],
      ['20260102000000', 'second'],
    ]);
    expect(files[0]?.sha256).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('refuses a misnamed file and two files of the same version', async () => {
    await write('0001_first.sql');
    await expect(readMigrations(dir)).rejects.toThrow('0001_first.sql is not named');
    await rm(join(dir, 'migrations', '0001_first.sql'));
    await write('20260101000000_a.sql');
    await write('20260101000000_b.sql');
    await expect(readMigrations(dir)).rejects.toThrow('20260101000000_b.sql has the version of the file before it');
  });
});

it('urlAs changes the login and keeps the rest, with any password', () => {
  const url = new URL(
    urlAs('postgresql://postgres:secret@db:5432/enduva?sslmode=disable', 'enduva_backup', 'p@s/s%:#?'),
  );
  expect([url.username, decodeURIComponent(url.password), url.host, url.pathname, url.search]).toEqual([
    'enduva_backup',
    'p@s/s%:#?',
    'db:5432',
    '/enduva',
    '?sslmode=disable',
  ]);
});
