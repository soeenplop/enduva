import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  checkGate,
  parseGate,
  pendingMigrations,
  readMigrations,
  scramVerifier,
  splitStatements,
  transactionControl,
  urlAs,
} from '../src/migrate.js';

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

const firstWords = (sql: string) => splitStatements(sql).map(({ words }) => words[0]);

describe('splitStatements', () => {
  it('splits at top-level semicolons only and names each statement by its first word', () => {
    const sql = `
      -- commit; in a comment
      /* rollback; /* nested */ still a comment; */
      create table app.t (note text default 'it''s; commit;', "end;" int);
      do $$ begin perform 1; end $$;
      create function app.f() returns text language plpgsql as $body$ begin return 'x;'; end $body$;
      select E'\\'; commit;', e'it\\'s; end;', U&'a;b', $1;
      do $é$ begin perform 1; end; $é$;
      select a$b$c from t$1;
      COMMIT;
      End;`;
    expect(firstWords(sql)).toEqual(['create', 'do', 'create', 'select', 'do', 'select', 'commit', 'end']);
  });

  it('ends a -- comment at a carriage return as PostgreSQL does', () => {
    expect(firstWords('create table t (id int); -- note\rcommit and chain;')).toEqual(['create', 'commit']);
    expect(firstWords('create table t (id int); -- note\r\ncommit;')).toEqual(['create', 'commit']);
    expect(firstWords('select 1 -- note\rfrom t;')).toEqual(['select']);
  });

  it('keeps each statement text exactly as written', () => {
    expect(splitStatements("select ';';\n-- only a comment;\ncreate table t ();").map((s) => s.text)).toEqual([
      "select ';'",
      '\n-- only a comment;\ncreate table t ()',
    ]);
  });

  it('keeps every fragment that is more than whitespace and comments, words or not', () => {
    expect(splitStatements('create table t (id int); );').map((s) => s.text)).toEqual([
      'create table t (id int)',
      ' )',
    ]);
    expect(splitStatements("select 1; 'x'; 42; (; -- c\n /* d */ ;").map((s) => s.words)).toEqual([
      ['select'],
      [],
      [],
      [],
    ]);
  });

  it('continues an escape string across a line break, as PostgreSQL does', () => {
    const sql = "select E'it\\'s'\n  -- a comment between\n  'still \\' escaped; commit;';\nselect 'a'\n'b';";
    expect(firstWords(sql)).toEqual(['select', 'select']);
    // A comment between the segments may hold a quote and may start right after the closing quote.
    expect(firstWords("select E'a'\n-- Bob's note\n; select 2;")).toEqual(['select', 'select']);
    expect(firstWords("select E'a' -- Bob's note\n'b\\'c'; commit;")).toEqual(['select', 'commit']);
    expect(firstWords("select E'a' -- note\r  -- Bob's\r\n'b\\';'; select 3;")).toEqual(['select', 'select']);
    expect(firstWords("select E'a' -- Bob's note")).toEqual(['select']);
    // Without a line break the next quote starts a new, plain string: its backslash escapes nothing.
    expect(firstWords("select E'a' 'b\\'; commit;")).toEqual(['select', 'commit']);
  });

  it('refuses unterminated comments, strings, identifiers and dollar quotes', () => {
    for (const sql of ['/* a', "select 'a", 'select "a', 'do $x$ begin', "select E'\\'"])
      expect(() => splitStatements(sql)).toThrow('unterminated');
  });

  it('reads the baseline in well under a second', async () => {
    const started = performance.now();
    const files = await readMigrations(new URL('../../../db', import.meta.url).pathname);
    const statements = files.map((f) => splitStatements(f.sql));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(statements.map((s) => transactionControl(s))).toEqual(files.map(() => undefined));
  });
});

describe('transactionControl', () => {
  const control = (sql: string) => transactionControl(splitStatements(sql));

  it('names every statement that ends, starts or splits the transaction', () => {
    const cases: Record<string, string> = {
      commit: 'COMMIT',
      'COMMIT AND CHAIN': 'COMMIT',
      'commit and no chain': 'COMMIT',
      'commit work': 'COMMIT',
      "commit prepared 'x'": 'COMMIT',
      'end transaction': 'END',
      'end and chain': 'END',
      rollback: 'ROLLBACK',
      'rollback and chain': 'ROLLBACK',
      'rollback to savepoint s': 'ROLLBACK',
      "rollback prepared 'x'": 'ROLLBACK',
      'abort and chain': 'ABORT',
      "prepare transaction 'x'": 'PREPARE',
      'savepoint s': 'SAVEPOINT',
      'release savepoint s': 'RELEASE',
      begin: 'BEGIN',
      'start transaction': 'START',
    };
    for (const [statement, keyword] of Object.entries(cases))
      expect(control(`create table t (id int); -- x\r${statement}; select 1;`)).toBe(keyword);
  });

  it('refuses SQL-standard function bodies instead of parsing them', () => {
    expect(control('create function f() returns int language sql begin atomic select 1; end;')).toMatch('BEGIN ATOMIC');
    // Valid SQL that merely looks like one is refused as well: the split never depends on telling them apart.
    expect(control('select begin atomic from (values (1)) as t(begin); commit;')).toMatch('BEGIN ATOMIC');
  });

  it('lets transaction words inside bodies, strings and identifiers pass', () => {
    expect(control(`do $$ begin commit; end $$; select 'commit', "end" from t; create table commits ();`)).toBe(
      undefined,
    );
  });
});

describe('scramVerifier', () => {
  it('has the format PostgreSQL stores', () => {
    const verifier = scramVerifier('enduva-local-api', Buffer.alloc(16, 1));
    expect(verifier).toMatch(/^SCRAM-SHA-256\$4096:AQEBAQEBAQEBAQEBAQEBAQ==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/);
    expect(verifier).not.toContain('enduva-local-api');
    expect(scramVerifier('enduva-local-api')).not.toBe(scramVerifier('enduva-local-api'));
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
