// Change feed of the sync protocol (ADR-0004) at the database level: one sequence number per write transaction,
// numbers that become visible in commit order under parallel writers, database-only versions, and a purge that can
// only remove expired rows. Runs on the test-only entity `sync_test.notes` (test/fixtures/sync-test-entity.sql).
// Unlike the other suites these tests commit; afterAll removes their rows.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createDatabase,
  withUserTx,
  withWorkerScanTx,
  withWorkerTx,
  type Database,
  type Transaction,
} from '../../src/index.js';
import {
  adminUrl,
  apiUrl,
  attempt,
  claimsFor,
  openDatabase,
  pgCode,
  rolledBack,
  USER_A,
  USER_B,
  workerUrl,
} from './support.js';

const fixture = readFileSync(new URL('../fixtures/sync-test-entity.sql', import.meta.url), 'utf8');

let admin: Database;
let api: Database;
let worker: Database;

beforeAll(async () => {
  admin = openDatabase(adminUrl());
  await admin.execute(sql.raw(fixture));
  // Enough connections for the parallel writers plus a reader.
  api = createDatabase({ connectionString: apiUrl('pooler'), max: 16, applicationName: 'enduva-db-tests' });
  worker = openDatabase(workerUrl('pooler'));
});

afterAll(async () => {
  await admin.execute(sql`delete from sync_test.notes where user_id in (${USER_A}, ${USER_B})`);
  await Promise.all([admin.$client.end(), api.$client.end(), worker.$client.end()]);
});

const asUser = <T>(userId: string, fn: (tx: Transaction) => Promise<T>) => withUserTx(api, claimsFor(userId), fn);
/** The transaction's sequence number (for the user the transaction acts for). */
const begin = async (tx: Transaction) =>
  Number((await tx.execute<{ seq: string }>(sql`select app.sync_begin() as seq`)).rows[0]!.seq);
/** The persisted `last_seq`, as the transaction sees it. */
const lastSeq = async (tx: Transaction) =>
  Number((await tx.execute<{ seq: string }>(sql`select last_seq as seq from app.sync_state`)).rows[0]!.seq);
const insertNote = (tx: Transaction, userId: string, id = randomUUID()) =>
  tx.execute(sql`insert into sync_test.notes (id, user_id, title) values (${id}, ${userId}, 'note')`).then(() => id);

type NoteRow = {
  id: string;
  version: string;
  change_seq: string;
};
const note = async (tx: Transaction, id: string) =>
  (await tx.execute<NoteRow>(sql`select id, version, change_seq from sync_test.notes where id = ${id}`)).rows[0]!;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('sequence numbers', () => {
  it('stamps every row of a transaction with one number and versions them in the database', async () => {
    const [first, second, seq] = await asUser(USER_A, async (tx) => {
      const s = await begin(tx);
      return [await insertNote(tx, USER_A), await insertNote(tx, USER_A), s] as const;
    });
    const rows = await asUser(USER_A, async (tx) => [await note(tx, first), await note(tx, second)]);
    expect(rows.map((row) => [row.version, Number(row.change_seq)])).toEqual([
      ['1', seq],
      ['1', seq],
    ]);

    // Without app.sync_begin the trigger takes the number itself, once per transaction.
    const updated = await asUser(USER_A, async (tx) => {
      await tx.execute(sql`update sync_test.notes set title = 'edited' where id in (${first}, ${second})`);
      return [await note(tx, first), await note(tx, second)];
    });
    expect(updated.map((row) => row.version)).toEqual(['2', '2']);
    expect(Number(updated[0]!.change_seq)).toBe(seq + 1);
    expect(updated[1]!.change_seq).toBe(updated[0]!.change_seq);
  });

  it('takes a rolled-back savepoint’s allocation back and allocates afresh', async () => {
    const before = await asUser(USER_A, lastSeq);
    const stamped = await asUser(USER_A, async (tx) => {
      const inner = await tx
        .transaction(async (sp) => {
          const seq = await begin(sp);
          expect(await lastSeq(sp)).toBe(seq);
          throw Object.assign(new Error('roll back'), { seq });
        })
        .catch((error: { seq: number }) => error.seq);
      expect(inner).toBe(before + 1);
      // The counter went back with the savepoint. A surviving cache would answer `inner` without touching it, so
      // the persisted counter (not just the returned number) must show a fresh allocation.
      expect(await lastSeq(tx)).toBe(before);
      const id = await insertNote(tx, USER_A);
      expect(await lastSeq(tx)).toBe(before + 1);
      return Number((await note(tx, id)).change_seq);
    });
    expect(stamped).toBe(before + 1);
    // The next writer gets a higher number than the committed one.
    expect(await asUser(USER_A, begin)).toBe(before + 2);
  });

  it('reuses the number only within the allocating transaction', async () => {
    const [first, again] = await asUser(USER_A, async (tx) => [await begin(tx), await begin(tx)]);
    expect(again).toBe(first);
    // A new transaction can't see the old transaction as its own.
    expect(await asUser(USER_A, begin)).toBe(first + 1);
  });

  it('refuses to set versions, sequence numbers or timestamps, and to rewind the feed', async () => {
    const id = randomUUID();
    const denied = async (statement: ReturnType<typeof sql>) =>
      rolledBack(
        (fn) => asUser(USER_A, fn),
        async (tx) => {
          await insertNote(tx, USER_A, id);
          return tx.execute(statement).then(
            () => 'ok',
            (error: unknown) => pgCode(error),
          );
        },
      );
    expect(await denied(sql`update sync_test.notes set version = 9 where id = ${id}`)).toBe('42501');
    expect(await denied(sql`update sync_test.notes set change_seq = 9 where id = ${id}`)).toBe('42501');
    expect(await denied(sql`update sync_test.notes set updated_at = now() where id = ${id}`)).toBe('42501');
    // Only app.sync_begin() writes the sequence.
    expect(await denied(sql`update app.sync_state set last_seq = last_seq + 1`)).toBe('42501');
    expect(await denied(sql`update app.sync_state set seq_xact = 1`)).toBe('42501');
    expect(await denied(sql`insert into app.sync_state (user_id) values (${USER_A})`)).toBe('42501');
    expect(await denied(sql`update app.sync_state set purged_seq = 1`)).toBe('42501');
    const workerRewind = await rolledBack(
      (fn) => withWorkerTx(worker, USER_A, fn),
      (tx) =>
        tx.execute(sql`update app.sync_state set purged_seq = last_seq + 1`).then(
          () => 'ok',
          (error: unknown) => pgCode(error),
        ),
    );
    expect(workerRewind).toBe('23514');
  });
});

describe('commit order', () => {
  it('makes a second writer wait for the first one’s commit', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let holding!: () => void;
    const locked = new Promise<void>((resolve) => (holding = resolve));
    let firstSeq = 0;
    let secondSeq: number | undefined;
    const first = asUser(USER_A, async (tx) => {
      firstSeq = await begin(tx);
      await insertNote(tx, USER_A);
      holding();
      await held;
    });
    let second: Promise<void> | undefined;
    try {
      await locked;
      second = asUser(USER_A, async (tx) => {
        secondSeq = await begin(tx);
      });
      // Another user's writer doesn't wait, and by then the second writer has had time to finish if it could.
      expect(await asUser(USER_B, begin)).toBeGreaterThan(0);
      await sleep(200);
      expect(secondSeq).toBeUndefined();
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    expect(secondSeq).toBe(firstSeq + 1);
  });

  it('never lets a pull skip a lower number that commits later (parallel writers, interleaved pulls)', async () => {
    const committed = new Set<string>();
    const seen = new Set<string>();
    let cursor = await asUser(USER_A, async (tx) =>
      Number(
        (await tx.execute<{ seq: string }>(sql`select coalesce(max(change_seq), 0) as seq from sync_test.notes`))
          .rows[0]!.seq,
      ),
    );
    const pull = () =>
      asUser(USER_A, async (tx) => {
        const { rows } = await tx.execute<NoteRow>(
          sql`select id, version, change_seq from sync_test.notes where change_seq > ${cursor}
              order by change_seq, id`,
        );
        for (const row of rows) {
          seen.add(row.id);
          cursor = Math.max(cursor, Number(row.change_seq));
        }
      });

    let writing = true;
    const puller = (async () => {
      while (writing) await pull();
    })();
    // Each writer takes its number, then waits a random time before writing and committing, so commits interleave
    // with pulls. Every fifth one rolls back.
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        await sleep(Math.random() * 50);
        await asUser(USER_A, async (tx) => {
          await begin(tx);
          await sleep(Math.random() * 30);
          const ids = [await insertNote(tx, USER_A), await insertNote(tx, USER_A)];
          if (i % 5 === 0) throw new Error('roll back');
          return ids;
        }).then(
          (ids) => ids.forEach((id) => committed.add(id)),
          () => undefined,
        );
      }),
    );
    writing = false;
    await puller;
    await pull();
    expect(committed.size).toBe(64);
    expect([...seen].sort()).toEqual([...committed].sort());
  });
});

describe('purge', () => {
  /** Turns a live note into a tombstone deleted `days` ago, bypassing the stamp trigger (migration role only). */
  const backdate = (id: string, days: number) =>
    admin.transaction(async (tx) => {
      await tx.execute(sql`alter table sync_test.notes disable trigger sync_stamp`);
      await tx.execute(
        sql`update sync_test.notes set deleted_at = now() - make_interval(days => ${days}) where id = ${id}`,
      );
      await tx.execute(sql`alter table sync_test.notes enable trigger sync_stamp`);
    });

  it('lets the worker find and delete expired tombstones only', async () => {
    const [expired, recent, live] = await asUser(USER_A, async (tx) => [
      await insertNote(tx, USER_A),
      await insertNote(tx, USER_A),
      await insertNote(tx, USER_A),
    ]);
    await backdate(expired, 91);
    await backdate(recent, 89);

    const scanned = await withWorkerScanTx(worker, async (tx) =>
      (await tx.execute<{ id: string }>(sql`select id from sync_test.notes`)).rows.map((row) => row.id),
    );
    expect(scanned).toContain(expired);
    expect(scanned).not.toContain(recent);
    expect(scanned).not.toContain(live);

    const deleted = await withWorkerTx(worker, USER_A, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`delete from sync_test.notes returning id`);
      return rows.map((row) => row.id);
    });
    expect(deleted).toContain(expired);
    expect(deleted).not.toContain(recent);
    expect(deleted).not.toContain(live);
    // Not another user's, even expired.
    const othersExpired = await asUser(USER_B, (tx) => insertNote(tx, USER_B));
    await backdate(othersExpired, 91);
    const deleteAs = (userId: string) =>
      withWorkerTx(
        worker,
        userId,
        async (tx) => (await tx.execute(sql`delete from sync_test.notes where id = ${othersExpired}`)).rowCount,
      );
    expect(await deleteAs(USER_A)).toBe(0);
    expect(await deleteAs(USER_B)).toBe(1);
  });

  it('lets the worker delete only expired log rows', async () => {
    const logRow = (tx: Transaction, id: string) =>
      tx.execute(
        sql`insert into app.sync_mutations (user_id, mutation_id, entity_id, op, status, reason)
            values (${USER_A}, ${id}, gen_random_uuid(), 'delete', 'rejected', 'unknown_entity')`,
      );
    const [fresh, expired] = [randomUUID(), randomUUID()];
    await asUser(USER_A, async (tx) => {
      await logRow(tx, fresh);
      await logRow(tx, expired);
    });
    await admin.execute(
      sql`update app.sync_mutations set applied_at = now() - interval '91 days' where mutation_id = ${expired}`,
    );
    try {
      const deleted = await rolledBack(
        (fn) => withWorkerTx(worker, USER_A, fn),
        async (tx) =>
          (
            await tx.execute<{ mutation_id: string }>(sql`delete from app.sync_mutations returning mutation_id`)
          ).rows.map((row) => row.mutation_id),
      );
      expect(deleted).toEqual([expired]);
    } finally {
      await admin.execute(sql`delete from app.sync_mutations where mutation_id in (${fresh}, ${expired})`);
    }
  });

  it('keeps client text out of the delivery log', async () => {
    const insert = (entity: string | null, reason: string) =>
      rolledBack(
        (fn) => asUser(USER_A, fn),
        (tx) =>
          tx
            .execute(
              sql`insert into app.sync_mutations (user_id, mutation_id, entity, entity_id, op, status, reason)
                  values (${USER_A}, gen_random_uuid(), ${entity}, gen_random_uuid(), 'delete', 'rejected', ${reason})`,
            )
            .then(
              () => 'ok',
              (error: unknown) => pgCode(error),
            ),
      );
    expect(await insert(null, 'unknown_entity')).toBe('ok');
    expect(await insert('my_private_note', 'unknown_entity')).toBe('23514');
    expect(await insert('note', 'invalid_payload')).toBe('ok');
    expect(await insert('not_registered', 'invalid_payload')).toBe('23503');
    expect(await insert('note', 'some free text')).toBe('23514');
  });

  it('denies enduva_worker reads on sync_entities while still enforcing its FK on sync_mutations inserts', async () => {
    expect(
      await attempt(() =>
        withWorkerTx(
          worker,
          USER_A,
          async (tx) => (await tx.execute(sql`select 1 from app.sync_entities`)).rowCount ?? 0,
        ),
      ),
    ).toEqual({ denied: true });
    expect(
      await attempt(() =>
        withWorkerScanTx(worker, async (tx) => (await tx.execute(sql`select 1 from app.sync_entities`)).rowCount ?? 0),
      ),
    ).toEqual({ denied: true });

    const insertAsWorker = (entity: string) =>
      rolledBack(
        (fn) => withWorkerTx(worker, USER_A, fn),
        (tx) =>
          tx
            .execute(
              sql`insert into app.sync_mutations (user_id, mutation_id, entity, entity_id, op, status, reason)
                  values (${USER_A}, gen_random_uuid(), ${entity}, gen_random_uuid(), 'delete', 'rejected', 'invalid_payload')`,
            )
            .then(
              () => 'ok',
              (error: unknown) => pgCode(error),
            ),
      );
    expect(await insertAsWorker('activity')).toBe('ok');
    expect(await insertAsWorker('not_registered')).toBe('23503');
  });
});

describe('synced tables', () => {
  // The checklist of packages/db/README.md → Synced tables, for every table with a change feed column.
  it('follow the checklist', async () => {
    const { rows } = await admin.execute<{ table: string; problems: string[] }>(
      sql`select c.oid::regclass::text as table, array_remove(array[
            case when pg_get_userbyid(c.relowner) <> 'enduva_owner' then 'owner' end,
            case when not (c.relrowsecurity and c.relforcerowsecurity) then 'rls' end,
            case when not exists (select from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal
                                  and t.tgfoid = 'app.sync_stamp()'::regprocedure and t.tgenabled = 'O'
                                  and t.tgtype & 1 = 1 and t.tgtype & 2 = 2 and t.tgtype & 4 = 4 and t.tgtype & 16 = 16) then 'stamp' end,
            case when not exists (select from pg_policy p where p.polrelid = c.oid and p.polname = 'own_rows') then 'own_rows' end,
            case when not exists (select from pg_policy p where p.polrelid = c.oid and p.polname = 'delete_expired_only'
                                  and not p.polpermissive and p.polcmd = 'd') then 'purge_policy' end,
            case when exists (select from pg_attribute a, unnest(array['enduva_api', 'enduva_worker']) r(role),
                                unnest(array['INSERT', 'UPDATE']) priv(p)
                              where a.attrelid = c.oid and a.attname in ('version', 'change_seq', 'created_at', 'updated_at', 'user_id', 'id')
                                and not (priv.p = 'INSERT' and a.attname in ('id', 'user_id'))
                                and has_column_privilege(r.role, c.oid, a.attnum, priv.p)) then 'grants' end,
            case when has_table_privilege('enduva_api', c.oid, 'delete, truncate') then 'api_delete' end
          ], null) as problems
          from pg_class c
          where c.relkind in ('r', 'p') and c.relnamespace in ('app'::regnamespace, 'sync_test'::regnamespace)
            and exists (select from pg_attribute a where a.attrelid = c.oid and a.attname = 'change_seq')`,
    );
    expect(rows).toContainEqual({ table: 'sync_test.notes', problems: [] });
    expect(rows.filter((row) => row.problems.length > 0)).toEqual([]);
  });
});
