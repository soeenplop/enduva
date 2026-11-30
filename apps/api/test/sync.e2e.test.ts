// Sync protocol end to end (ADR-0004, task 1.0a) against the LOCAL Supabase stack: the API on the transaction pooler,
// real Postgres, and the test-only entity `sync_test.notes` (packages/db/test/fixtures/sync-test-entity.sql). Covers
// every case 02-architecture → Offline-first sync requires.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  Problem,
  type SyncMutation,
  SyncPullResponse,
  SyncPushResponse,
  type SyncRecord,
  SyncSnapshotResponse,
} from '@enduva/contracts';
import { createDatabase, type Database, withUserTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';

import { type SyncEntity, SyncRegistry } from '../src/sync/entity.js';
import { snapshotPage } from '../src/sync/feed.js';
import { purgeSync, purgeUser } from '../src/sync/purge.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser as createUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: sync e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const fixture = readFileSync(
  new URL('../../../packages/db/test/fixtures/sync-test-entity.sql', import.meta.url),
  'utf8',
);

const notes: SyncEntity = {
  name: 'note',
  table: { schema: 'sync_test', name: 'notes' },
  payload: z.strictObject({ title: z.string().min(1).max(200), body: z.string().nullable() }),
  columns: { title: 'title', body: 'body' },
};
const registry = new SyncRegistry([notes]);

describe.skipIf(auth === undefined)('sync (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  let api: Database;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    await admin.execute(sql.raw(fixture));
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    api = createDatabase({ connectionString: LOCAL_POOLER_URL, max: 2 });
    app = await createTestApp(testEnv({ DATABASE_URL: LOCAL_POOLER_URL, AUTH_ISSUER: auth.issuer }), {
      syncEntities: [notes],
    });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end(), api?.$client.end()]);
  });

  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    return session;
  }

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  const pushRaw = (user: Session, mutations: unknown) =>
    http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
  async function push(user: Session, ...mutations: SyncMutation[]) {
    const res = await pushRaw(user, mutations);
    expect(res.status).toBe(200);
    return SyncPushResponse.parse(res.body).results;
  }
  const pullRaw = (user: Session, query: Record<string, string | number> = {}) =>
    http(app).get('/v1/sync/pull').query(query).set('authorization', bearer(user));
  async function pull(user: Session, cursor?: string, limit?: number) {
    const res = await pullRaw(user, { ...(cursor && { cursor }), ...(limit && { limit }) });
    expect(res.status).toBe(200);
    return SyncPullResponse.parse(res.body);
  }
  /** Pulls until `hasMore` is false. */
  async function pullAll(user: Session, cursor?: string) {
    const changes: SyncRecord[] = [];
    for (;;) {
      const page = await pull(user, cursor);
      changes.push(...page.changes);
      cursor = page.cursor;
      if (!page.hasMore) return { changes, cursor };
    }
  }
  async function snapshot(user: Session, limit?: number) {
    const records: SyncRecord[] = [];
    let page: string | undefined;
    for (;;) {
      const res = await http(app)
        .get('/v1/sync/snapshot')
        .query({ ...(page && { page }), ...(limit && { limit }) })
        .set('authorization', bearer(user));
      expect(res.status).toBe(200);
      const body = SyncSnapshotResponse.parse(res.body);
      records.push(...body.records);
      if (body.nextPage === null) return { records, cursor: body.cursor! };
      page = body.nextPage;
    }
  }

  type Upsert = Extract<SyncMutation, { op: 'upsert' }>;
  const create = (id: string, title = 'note', body: string | null = null): Upsert => ({
    mutationId: randomUUID(),
    entity: 'note',
    entityId: id,
    op: 'upsert',
    payload: { title, body },
  });
  const update = (id: string, baseVersion: number, title: string): Upsert => ({
    ...create(id, title),
    baseVersion,
  });
  const restore = (id: string, baseVersion: number, title: string): SyncMutation => ({
    mutationId: randomUUID(),
    entity: 'note',
    entityId: id,
    op: 'restore',
    baseVersion,
    payload: { title, body: null },
  });
  const remove = (id: string, baseVersion: number): SyncMutation => ({
    mutationId: randomUUID(),
    entity: 'note',
    entityId: id,
    op: 'delete',
    baseVersion,
  });

  /**
   * Ages a tombstone past the retention window (migration role, without the stamp trigger) and runs the user's purge.
   * Only that user's: the seeded log rows other suites rely on stay.
   */
  async function deleteAndPurge(user: Session, ...ids: string[]) {
    await age(...ids);
    await purgeUser(worker, registry, user.userId);
  }
  /** Moves tombstones past the retention window (migration role, without the stamp trigger). */
  const age = (...ids: string[]) =>
    admin.transaction(async (tx) => {
      await tx.execute(sql`alter table sync_test.notes disable trigger sync_stamp`);
      for (const id of ids)
        await tx.execute(sql`update sync_test.notes set deleted_at = now() - interval '91 days' where id = ${id}`);
      await tx.execute(sql`alter table sync_test.notes enable trigger sync_stamp`);
    });

  /** A device's local store: applies pulled records like the client does. */
  const apply = (store: Map<string, SyncRecord>, records: readonly SyncRecord[]) => {
    for (const record of records) {
      if (record.deleted) store.delete(record.id);
      else store.set(record.id, record);
    }
    return store;
  };
  const serverState = async (user: Session) => apply(new Map(), (await snapshot(user)).records);

  it('creates, pulls and answers with the server record', async () => {
    const user = await newUser();
    const id = randomUUID();
    const [result] = await push(user, create(id, 'Run', 'easy'));
    expect(result).toMatchObject({ status: 'applied', duplicate: false, version: 1, reason: null });
    expect(result!.record).toEqual({
      entity: 'note',
      id,
      version: 1,
      deleted: false,
      data: { title: 'Run', body: 'easy' },
    });
    const { changes, hasMore } = await pull(user);
    expect(changes).toEqual([result!.record]);
    expect(hasMore).toBe(false);
  });

  it('applies a duplicate delivered via two paths once, also in parallel', async () => {
    const user = await newUser();
    const id = randomUUID();
    const first = create(id);
    // Watch → API directly, then the same mutation relayed by the iPhone.
    const [direct] = await push(user, first);
    const [relayed] = await push(user, first);
    expect(direct).toMatchObject({ status: 'applied', duplicate: false, version: 1 });
    expect(relayed).toMatchObject({ status: 'applied', duplicate: true, version: 1, record: direct!.record });

    const edit = update(id, 1, 'edited');
    const results = (await Promise.all([push(user, edit), push(user, edit), push(user, edit)])).flat();
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(results.every((r) => r.status === 'applied' && r.version === 2)).toBe(true);
    const state = await serverState(user);
    expect(state.get(id)).toMatchObject({ version: 2, data: { title: 'edited' } });
  });

  it('lets a delete win over a stale update, and restores only from the tombstone version', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, create(id));
    const [deleted] = await push(user, remove(id, 1));
    expect(deleted).toMatchObject({ status: 'applied', version: 2, record: { deleted: true, data: null } });

    const [stale] = await push(user, update(id, 1, 'delayed watch edit'));
    expect(stale).toMatchObject({ status: 'conflict', version: 2, record: { deleted: true } });
    const [again] = await push(user, remove(id, 2));
    expect(again).toMatchObject({ status: 'conflict', record: { deleted: true } });

    // Restoring needs the explicit op and the tombstone's exact version.
    expect((await push(user, restore(id, 1, 'stale undo')))[0]).toMatchObject({ status: 'conflict' });
    const [restored] = await push(user, restore(id, 2, 'restored'));
    expect(restored).toMatchObject({
      status: 'applied',
      version: 3,
      record: { deleted: false, data: { title: 'restored' } },
    });
    expect((await push(user, restore(id, 3, 'live')))[0]).toMatchObject({ status: 'conflict', version: 3 });
    expect((await push(user, restore(randomUUID(), 1, 'absent')))[0]).toMatchObject({ status: 'gone' });
  });

  it('never lets a queued edit resurrect a tombstone whose version it happens to carry', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, create(id));
    // The Watch queued two edits (bases 1 and 2) while the iPhone deleted version 1, making tombstone version 2.
    await push(user, remove(id, 1));
    const results = await push(user, update(id, 1, 'watch edit 1'), update(id, 2, 'watch edit 2'));
    expect(results.map((r) => [r.status, r.record?.deleted])).toEqual([
      ['conflict', true],
      ['conflict', true],
    ]);
    expect((await serverState(user)).has(id)).toBe(false);
  });

  it('replays a duplicate with its logged target, and with a record only where one belongs', async () => {
    const user = await newUser();
    const [original, other] = [randomUUID(), randomUUID()];
    const first = create(original, 'original');
    await push(user, first);
    // A buggy client reuses the mutation id for another row: the replay describes the original, and nothing is
    // created.
    const [reused] = await push(user, { ...create(other, 'other'), mutationId: first.mutationId });
    expect(reused).toMatchObject({ status: 'applied', duplicate: true, record: { id: original } });
    expect((await serverState(user)).has(other)).toBe(false);

    // A stored `gone` stays without a record, even once the row exists.
    const late = randomUUID();
    const edit = update(late, 1, 'before create');
    expect((await push(user, edit))[0]).toMatchObject({ status: 'gone' });
    await push(user, create(late));
    const [replayed] = await push(user, edit);
    expect(replayed).toMatchObject({ status: 'gone', duplicate: true, version: null });
    expect(replayed!.record).toBeUndefined();
  });

  it('answers gone to an offline edit after the target was deleted and purged', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, create(id));
    const { cursor } = await pullAll(user);
    await push(user, remove(id, 1));
    await deleteAndPurge(user, id);

    const [edit, removal] = await push(user, update(id, 1, 'offline edit'), remove(id, 1));
    expect(edit).toMatchObject({ status: 'gone', version: null, reason: null });
    expect(edit!.record).toBeUndefined();
    expect(removal).toMatchObject({ status: 'gone' });
    // Never turned into a create.
    expect((await serverState(user)).has(id)).toBe(false);
    // The device's cursor predates the purged delete.
    const expired = await pullRaw(user, { cursor });
    expect(expired.status).toBe(410);
    expect(Problem.parse(expired.body).code).toBe('sync_cursor_expired');
  });

  it('expires a cursor that stopped inside a sequence whose later tombstone was purged', async () => {
    const user = await newUser();
    const [low, high] = [
      '00000000-0000-4000-8000-' + randomUUID().slice(-12),
      'ffffffff-ffff-4fff-bfff-' + randomUUID().slice(-12),
    ];
    await push(user, create(low), create(high));
    const { cursor: start } = await pullAll(user);
    // One transaction deletes both, so both tombstones share a sequence number.
    await push(user, remove(low, 1), remove(high, 1));
    const page = await pull(user, start, 1);
    expect(page.changes.map((c) => c.id)).toEqual([low]);
    expect(page.hasMore).toBe(true);
    // The later tombstone of that sequence is purged before the device pulls on.
    await deleteAndPurge(user, low, high);
    const res = await pullRaw(user, { cursor: page.cursor });
    expect(res.status).toBe(410);
    expect(Problem.parse(res.body).code).toBe('sync_cursor_expired');
  });

  it('purges expired tombstones and log rows through the scanning job, and nothing recent', async () => {
    const user = await newUser();
    const [old, recent] = [randomUUID(), randomUUID()];
    const oldCreate = create(old);
    await push(user, oldCreate, create(recent));
    await push(user, remove(old, 1), remove(recent, 1));
    await age(old);
    await admin.execute(
      sql`update app.sync_mutations set applied_at = now() - interval '91 days' where mutation_id = ${oldCreate.mutationId}`,
    );
    const counts = await purgeSync(worker, registry);
    expect(counts.tombstones).toBeGreaterThanOrEqual(1);
    expect(counts.mutations).toBeGreaterThanOrEqual(1);
    const left = await admin.execute<{ id: string }>(
      sql`select id from sync_test.notes where id in (${old}, ${recent})`,
    );
    expect(left.rows.map((r) => r.id)).toEqual([recent]);
    const log = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.sync_mutations where user_id = ${user.userId}`,
    );
    // Four logged mutations, one of them expired.
    expect(log.rows[0]!.n).toBe(3);
  });

  it('resolves concurrent edits from Watch and iPhone with one winner and one conflict', async () => {
    const user = await newUser();
    const id = randomUUID();
    await push(user, create(id));
    const [watch, phone] = await Promise.all([push(user, update(id, 1, 'watch')), push(user, update(id, 1, 'phone'))]);
    const results = [watch[0]!, phone[0]!];
    const winner = results.find((r) => r.status === 'applied');
    const loser = results.find((r) => r.status === 'conflict');
    expect(winner?.version).toBe(2);
    expect(loser?.record).toEqual(winner?.record);
  });

  it('continues a multi-row transaction exactly across page boundaries', async () => {
    const user = await newUser();
    const ids = Array.from({ length: 5 }, () => randomUUID());
    await push(user, ...ids.map((id) => create(id)));
    const pages: SyncPullResponse[] = [];
    let cursor: string | undefined;
    do {
      pages.push(await pull(user, cursor, 2));
      cursor = pages.at(-1)!.cursor;
    } while (pages.at(-1)!.hasMore);
    expect(pages.map((page) => page.changes.length)).toEqual([2, 2, 1]);
    expect(pages.flatMap((page) => page.changes.map((c) => c.id)).sort()).toEqual([...ids].sort());
    expect((await pull(user, cursor)).changes).toEqual([]);
  });

  it('never skips a lower sequence that commits later (parallel pushes, interleaved pulls)', async () => {
    const user = await newUser();
    const seen = new Set<string>();
    let cursor: string | undefined;
    let writing = true;
    const puller = (async () => {
      while (writing) {
        const page = await pull(user, cursor);
        page.changes.forEach((change) => seen.add(change.id));
        cursor = page.cursor;
      }
    })();
    const ids = Array.from({ length: 40 }, () => randomUUID());
    await Promise.all(Array.from({ length: 20 }, (_, i) => push(user, create(ids[2 * i]!), create(ids[2 * i + 1]!))));
    writing = false;
    await puller;
    (await pullAll(user, cursor)).changes.forEach((change) => seen.add(change.id));
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('hands over from a snapshot to the pull without losing a write made during it', async () => {
    const user = await newUser();
    const [kept, edited, dropped] = [randomUUID(), randomUUID(), randomUUID()];
    await push(user, create(kept), create(edited), create(dropped));

    // Writes that commit while the snapshot's REPEATABLE READ transaction is open aren't in it.
    const late = randomUUID();
    const page = await withUserTx(
      api,
      { sub: user.userId, role: 'authenticated' },
      async (tx) => {
        await tx.execute(sql`select 1`); // takes the snapshot
        await push(user, create(late), update(edited, 1, 'edited later'), remove(dropped, 1));
        return snapshotPage(tx, registry, undefined, 100);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    expect(page.nextPage).toBeNull();
    expect(page.records.map((r) => r.id).sort()).toEqual([kept, edited, dropped].sort());

    const store = apply(new Map(), page.records);
    apply(store, (await pullAll(user, page.cursor!)).changes);
    expect(store).toEqual(await serverState(user));
    expect(store.get(edited)?.data).toEqual({ title: 'edited later', body: null });
    expect(store.has(dropped)).toBe(false);
    expect(store.has(late)).toBe(true);

    // A write between snapshot pages arrives through the pull as well.
    // Sorts after the first page's boundary, so only the watermark can keep it out of the later pages.
    const between = `ffffffff-ffff-4fff-bfff-${randomUUID().slice(-12)}`;
    const first = await http(app).get('/v1/sync/snapshot').query({ limit: 1 }).set('authorization', bearer(user));
    const firstPage = SyncSnapshotResponse.parse(first.body);
    expect(firstPage.nextPage).not.toBeNull();
    await push(user, create(between));
    const rest = await http(app)
      .get('/v1/sync/snapshot')
      .query({ page: firstPage.nextPage!, limit: 100 })
      .set('authorization', bearer(user));
    const lastPage = SyncSnapshotResponse.parse(rest.body);
    expect(lastPage.records.map((r) => r.id)).not.toContain(between);
    const resynced = apply(new Map(), [...firstPage.records, ...lastPage.records]);
    apply(resynced, (await pullAll(user, lastPage.cursor!)).changes);
    expect(resynced).toEqual(await serverState(user));
  });

  it('recovers from an expired cursor with a full resync and rebases the pending outbox', async () => {
    const user = await newUser();
    const [purged, edited, gone] = [randomUUID(), randomUUID(), randomUUID()];
    await push(user, create(purged), create(edited), create(gone));
    const device = await pullAll(user);
    const store = apply(new Map(), device.changes);

    // Meanwhile on another device: deletes that get purged, and a new note.
    const fresh = randomUUID();
    await push(user, remove(purged, 1), remove(gone, 1), create(fresh));
    await deleteAndPurge(user, purged);
    await deleteAndPurge(user, gone);
    expect((await pullRaw(user, { cursor: device.cursor })).status).toBe(410);

    // Offline edits waiting in the outbox, against the versions the device had.
    const outbox = [update(edited, 1, 'offline'), update(gone, 1, 'offline')];
    const resync = await snapshot(user, 1);
    store.clear();
    apply(store, resync.records);
    // Rebased: same ops, same base versions.
    const results = await push(user, ...outbox);
    expect(results.map((r) => r.status)).toEqual(['applied', 'gone']);
    apply(store, (await pullAll(user, resync.cursor)).changes);
    expect(store).toEqual(await serverState(user));
    expect([...store.keys()].sort()).toEqual([edited, fresh].sort());
    expect(store.get(edited)?.data).toEqual({ title: 'offline', body: null });
  });

  it('chains create → edit → delete made offline before the first sync', async () => {
    const user = await newUser();
    const id = randomUUID();
    const results = await push(user, create(id, 'draft'), update(id, 1, 'edit'), remove(id, 2));
    expect(results.map((r) => [r.status, r.version])).toEqual([
      ['applied', 1],
      ['applied', 2],
      ['applied', 3],
    ]);
    expect((await pull(user)).changes).toEqual([{ entity: 'note', id, version: 3, deleted: true, data: null }]);
    expect((await serverState(user)).has(id)).toBe(false);
  });

  it('rejects mutations it cannot apply and keeps others in the batch', async () => {
    const owner = await newUser();
    const other = await newUser();
    const taken = randomUUID();
    await push(owner, create(taken));
    const ok = randomUUID();
    const results = await push(
      other,
      { ...create(randomUUID()), entity: 'unknown' },
      { ...create(randomUUID()), payload: { title: '' } },
      { ...create(randomUUID()), payload: { title: 'x', body: null, extra: 1 } },
      create(taken),
      create(ok),
      create(ok),
    );
    expect(results.map((r) => [r.status, r.reason])).toEqual([
      ['rejected', 'unknown_entity'],
      ['rejected', 'invalid_payload'],
      ['rejected', 'invalid_payload'],
      ['rejected', 'id_conflict'],
      ['applied', null],
      ['conflict', null],
    ]);
    // Neither user sees the other's rows.
    expect((await pullAll(other)).changes.map((c) => c.id)).toEqual([ok]);
    expect((await pullAll(owner)).changes.map((c) => c.id)).toEqual([taken]);
  });

  it('refuses malformed requests', async () => {
    const user = await newUser();
    expect((await pushRaw(user, [])).status).toBe(400);
    expect((await pushRaw(user, [{ ...remove(randomUUID(), 1), payload: {} }])).status).toBe(400);
    expect((await pushRaw(user, [{ ...create(randomUUID()), op: 'delete' }])).status).toBe(400);
    expect((await pullRaw(user, { cursor: 'not-a-cursor' })).status).toBe(400);
    expect((await pullRaw(user, { limit: 0 })).status).toBe(400);
    const forged = Buffer.from(JSON.stringify({ v: 1, s: -1 })).toString('base64url');
    expect((await pullRaw(user, { cursor: forged })).status).toBe(400);
    expect((await http(app).get('/v1/sync/pull')).status).toBe(401);
  });
});
