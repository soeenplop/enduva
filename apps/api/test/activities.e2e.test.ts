// REST activities (task 1.1) against the LOCAL Supabase stack: list with filters and cursor pagination, detail with
// ETag, reads and edits only with the health-data consent, delete as a tombstone, and cross-tenant denial on every
// route.
import { randomUUID } from 'node:crypto';

import {
  Activity,
  type ActivityData,
  ActivityIndex,
  ActivityDuplicates,
  ActivityList,
  consentVersions,
  Problem,
  type SyncMutation,
  SyncPullResponse,
  SyncPushResponse,
} from '@enduva/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import { API_URL, localAuth, newUser as createUser, removeTestUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

/** Lowercase UUIDs sort as text the way Postgres sorts them as uuid. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: activities e2e tests need `db:start` + `db:reset`');

describe.skipIf(auth === undefined)('activities REST (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
        // Consent changes are recorded in the privacy event log first (ADR-0007).
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(created.map((userId) => removeTestUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function setConsent(user: Session, granted: boolean) {
    const body = granted
      ? { granted, consentVersion: consentVersions.health_data, source: 'web' }
      : { granted, source: 'web' };
    const res = await http(app).put('/v1/me/consents/health_data').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(200);
  }
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    created.push(session.userId);
    await setConsent(session, true);
    return session;
  }
  /** Creates activities through the sync push, as the devices do. */
  async function seed(user: Session, ...payloads: ActivityData[]): Promise<string[]> {
    const mutations: SyncMutation[] = payloads.map((payload) => ({
      mutationId: randomUUID(),
      entity: 'activity',
      entityId: randomUUID(),
      op: 'upsert',
      payload,
    }));
    const res = await http(app).post('/v1/sync/push').set('authorization', bearer(user)).send({ mutations });
    expect(SyncPushResponse.parse(res.body).results.every((r) => r.status === 'applied')).toBe(true);
    return mutations.map((m) => m.entityId);
  }
  const get = (user: Session, path: string, query: Record<string, string | number> = {}) =>
    http(app).get(`/v1/activities${path}`).query(query).set('authorization', bearer(user));
  const patch = (user: Session, id: string, body: unknown, ifMatch?: string) => {
    const req = http(app).patch(`/v1/activities/${id}`).set('authorization', bearer(user));
    return (ifMatch === undefined ? req : req.set('if-match', ifMatch)).send(body as object);
  };
  const remove = (user: Session, id: string) =>
    http(app).delete(`/v1/activities/${id}`).set('authorization', bearer(user));

  const merge = (user: Session, pair: ActivityDuplicates['pairs'][number]) =>
    http(app).post('/v1/activities/duplicates').set('authorization', bearer(user)).send({
      keepId: pair.recommended.id,
      keepTag: pair.recommended.tag,
      removeId: pair.alternative.id,
      removeTag: pair.alternative.tag,
    });

  it('compares across sources and merges only the reviewed version, scoped to the owner', async () => {
    const user = await newUser();
    const other = await newUser();
    const [health, fit] = await seed(
      user,
      activityData({ device: 'Connect', distanceM: 60000, durationS: 30966, avgHeartRate: 154, laps: [] }),
      activityData({
        source: 'fit',
        device: 'Garmin Forerunner 965',
        distanceM: 60005,
        durationS: 30996,
        avgHeartRate: 155,
        privateNotes: null,
      }),
    );
    const find = async () => ActivityDuplicates.parse((await get(user, '/duplicates')).body).pairs;
    const [pair] = await find();
    expect(pair?.recommended.id).toBe(fit);
    expect(pair?.alternative.id).toBe(health);
    expect((await merge(other, pair!)).status).toBe(404);
    const original = await get(user, '/' + fit);
    expect((await patch(user, fit!, { title: 'Race' }, original.headers['etag'])).status).toBe(200);
    expect((await merge(user, pair!)).status).toBe(412);
    const [fresh] = await find();
    await setConsent(user, false);
    expect((await get(user, '/duplicates')).status).toBe(403);
    expect((await merge(user, fresh!)).status).toBe(403);
    await setConsent(user, true);
    expect((await merge(user, fresh!)).status).toBe(204);
    expect(await find()).toEqual([]);
    expect((await get(user, '/' + health)).status).toBe(404);
    expect((await get(user, '/' + fit)).body).toMatchObject({
      title: 'Race',
      privateNotes: 'Felt good',
      source: 'fit',
      durationS: 30996,
    });
    expect((await merge(user, fresh!)).status).toBe(404);
  });

  it('rejects mismatches and manual or same-source activities and protects conflicting notes', async () => {
    const user = await newUser();
    await seed(
      user,
      activityData(),
      activityData(),
      activityData({ source: 'manual', externalId: null }),
      activityData({ source: 'fit', distanceM: 10500 }),
      activityData({ source: 'fit', durationS: 3800 }),
      activityData({ source: 'fit', sport: 'ride' }),
      activityData({ source: 'fit', startedAt: '2026-11-20T07:31:01Z' }),
    );
    const find = async () => ActivityDuplicates.parse((await get(user, '/duplicates')).body).pairs;
    expect(await find()).toEqual([]);
    await seed(user, activityData({ source: 'fit', privateNotes: 'Different' }));
    const pairs = await find();
    expect(pairs).toHaveLength(2);
    expect((await merge(user, pairs[0]!)).status).toBe(412);
    expect(await find()).toHaveLength(2);
  });

  it('keeps existing share links intact and rejects a merge across unrelated recordings', async () => {
    const user = await newUser();
    const [health, fit] = await seed(user, activityData(), activityData({ source: 'fit' }));
    const { pairs } = ActivityDuplicates.parse((await get(user, '/duplicates')).body);
    expect(
      (
        await http(app)
          .put('/v1/activities/' + health + '/share')
          .set('authorization', bearer(user))
          .send({})
      ).status,
    ).toBe(200);
    expect((await merge(user, pairs[0]!)).status).toBe(412);
    expect((await get(user, '/' + health + '/share')).status).toBe(200);
    expect((await get(user, '/' + fit)).status).toBe(200);
    const [unrelated] = await seed(user, activityData({ sport: 'ride' }));
    const tag = (await get(user, '/' + unrelated)).headers['etag'] as string;
    expect(
      (await merge(user, { ...pairs[0]!, alternative: { ...pairs[0]!.alternative, id: unrelated!, tag } })).status,
    ).toBe(412);
  });

  it('continues through tied duplicate pairs after a recording disappears', async () => {
    const user = await newUser();
    const [health] = await seed(user, activityData());
    const files = await seed(user, ...Array.from({ length: 26 }, () => activityData({ source: 'fit' })));
    const first = ActivityDuplicates.parse((await get(user, '/duplicates')).body);
    expect(first.pairs).toHaveLength(25);
    expect(first.pairs[0]!.alternative.id).toBe(health);
    expect((await remove(user, first.pairs[0]!.recommended.id)).status).toBe(204);
    const next = ActivityDuplicates.parse((await get(user, '/duplicates', { cursor: first.nextCursor! })).body);
    expect(next.nextCursor).toBeNull();
    expect([...first.pairs, ...next.pairs].map((pair) => pair.recommended.id).sort()).toEqual(files.sort());
    expect((await get(user, '/duplicates', { cursor: 'invalid' })).status).toBe(400);
  });

  it('lists live activities newest first, filtered and paginated', async () => {
    const user = await newUser();
    const at = (day: number) => `2026-10-${String(day).padStart(2, '0')}T06:00:00.000Z`;
    const ids = await seed(
      user,
      ...[1, 2, 3, 4, 5].map((day) => activityData({ startedAt: at(day), sport: day % 2 === 0 ? 'ride' : 'run' })),
    );
    // Same start time: the id breaks the tie, so no page repeats or skips one.
    const [twin] = await seed(user, activityData({ startedAt: at(3) }));

    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const res = await get(user, '', { limit: 2, ...(cursor && { cursor }) });
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = ActivityList.parse(res.body);
      pages.push(body.items.map((item) => item.id));
      cursor = body.nextCursor ?? undefined;
    } while (cursor !== undefined);
    const day3 = [ids[2]!, twin!].sort(byText).reverse();
    expect(pages.flat()).toEqual([ids[4], ids[3], ...day3, ids[1], ids[0]]);
    expect(pages.map((page) => page.length)).toEqual([2, 2, 2]);

    const rides = ActivityList.parse((await get(user, '', { sport: 'ride' })).body).items;
    expect(rides.map((item) => item.id)).toEqual([ids[3], ids[1]]);
    const window = ActivityList.parse((await get(user, '', { from: at(2), to: at(4) })).body).items;
    expect(window.map((item) => item.id).sort(byText)).toEqual([ids[1]!, ids[2]!, twin!].sort(byText));

    expect((await get(user, '', { sport: 'swim' })).status).toBe(400);
    expect((await get(user, '', { cursor: 'not-a-cursor' })).status).toBe(400);
    expect((await get(user, '', { limit: 1000 })).status).toBe(400);
  });

  it('serves the detail with laps, an ETag and the derived pace', async () => {
    const user = await newUser();
    const [run, swim] = await seed(
      user,
      activityData({ avgSpeedMps: null, distanceM: 10_000, movingTimeS: 3000 }),
      activityData({ sport: 'swim_pool', avgSpeedMps: 0.8, laps: [] }),
    );
    const res = await get(user, `/${run}`);
    expect(res.status).toBe(200);
    const body = Activity.parse(res.body);
    expect(body).toMatchObject({ id: run, version: 1, title: 'Morning run', pace: { unitM: 1000 } });
    expect(body.pace!.seconds).toBeCloseTo(300, 6);
    expect(body.laps).toHaveLength(2);
    expect(res.headers['etag']).toMatch(/^"1-[\w-]{22}"$/);
    expect(Activity.parse((await get(user, `/${swim}`)).body).pace).toEqual({ unitM: 100, seconds: 125 });
    expect((await get(user, `/${randomUUID()}`)).status).toBe(404);
    expect((await get(user, '/not-a-uuid')).status).toBe(400);
  });

  it('edits metadata with If-Match and the consent, and bumps the synced version', async () => {
    const user = await newUser();
    const [id] = await seed(user, activityData());
    const tag = (await get(user, `/${id}`)).headers['etag'] as string;

    expect((await patch(user, id!, { title: 'Edited' })).status).toBe(428);
    expect((await patch(user, id!, { title: 'Edited' }, '"9-AAAAAAAAAAAAAAAAAAAAAA"')).status).toBe(412);
    expect((await patch(user, id!, { durationS: 1 }, tag)).status).toBe(400);

    const res = await patch(user, id!, { title: 'Edited', rpe: null, sport: 'hike' }, tag);
    expect(res.status).toBe(200);
    expect(Activity.parse(res.body)).toMatchObject({ version: 2, title: 'Edited', rpe: null, sport: 'hike' });
    // Fields the edit leaves out stay as they were.
    expect(Activity.parse(res.body)).toMatchObject({
      privateNotes: 'Felt good',
      subType: 'trail',
      device: 'Apple Watch',
    });
    expect(res.headers['etag']).toMatch(/^"2-/);
    // The stale tag of version 1 no longer matches.
    expect((await patch(user, id!, { title: 'Again' }, tag)).status).toBe(412);

    // Devices see the edit through the feed.
    const pulled = SyncPullResponse.parse(
      (await http(app).get('/v1/sync/pull').set('authorization', bearer(user))).body,
    );
    expect(pulled.changes).toMatchObject([{ id, version: 2, data: { title: 'Edited', sport: 'hike' } }]);

    await setConsent(user, false);
    const refused = await patch(user, id!, { title: 'No consent' }, res.headers['etag']);
    expect(refused.status).toBe(403);
    expect(Problem.parse(refused.body).code).toBe('consent_required');
  });

  it('reads the list, the records and the detail only while the health-data consent is granted', async () => {
    const user = await newUser();
    const [id] = await seed(user, activityData());
    const reads = ['', '/records', `/${id}`];
    for (const path of reads) expect((await get(user, path)).status).toBe(200);

    await setConsent(user, false);
    for (const path of reads) {
      const refused = await get(user, path);
      expect(refused.status).toBe(403);
      expect(Problem.parse(refused.body).code).toBe('consent_required');
    }
    // Invalid input still answers 400 first, like the other health-data reads.
    expect((await get(user, '', { limit: 0 })).status).toBe(400);
    expect((await get(user, '/records', { sport: 'curling' })).status).toBe(400);
    expect((await get(user, '/not-a-uuid')).status).toBe(400);
    expect((await get(user, '/not-a-uuid/streams')).status).toBe(400);
    // Without Storage in this app, the stream read still answers the missing consent, not the missing Storage.
    const stream = await get(user, `/${id}/streams`);
    expect(stream.status).toBe(403);
    expect(Problem.parse(stream.body).code).toBe('consent_required');

    await setConsent(user, true);
    expect(ActivityList.parse((await get(user, '')).body).items.map((a) => a.id)).toEqual([id]);
    expect((await get(user, `/${id}`)).status).toBe(200);
  });

  it('deletes into a tombstone, also without consent', async () => {
    const user = await newUser();
    const [id] = await seed(user, activityData());
    await setConsent(user, false);
    expect((await remove(user, id!)).status).toBe(204);
    expect((await remove(user, id!)).status).toBe(404);
    const pulled = SyncPullResponse.parse(
      (await http(app).get('/v1/sync/pull').set('authorization', bearer(user))).body,
    );
    expect(pulled.changes).toMatchObject([{ id, version: 2, deleted: true }]);
    await setConsent(user, true);
    expect((await get(user, `/${id}`)).status).toBe(404);
    expect(ActivityList.parse((await get(user, '')).body).items).toEqual([]);
  });

  it('lists ids and start times for deletion without the consent, newest first and paged', async () => {
    const [user, other] = [await newUser(), await newUser()];
    const [older, newer] = await seed(
      user,
      activityData({ startedAt: '2026-11-01T07:00:00.000Z' }),
      activityData({ startedAt: '2026-11-02T07:00:00.000Z' }),
    );
    await seed(other, activityData());
    await setConsent(user, false);

    const first = await get(user, '/index', { limit: 1 });
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(ActivityIndex.parse(first.body)).toEqual({
      items: [{ id: newer, startedAt: '2026-11-02T07:00:00.000Z', shared: false }],
      nextOffset: 1,
    });
    // Nothing else about the activity.
    expect(Object.keys((first.body as { items: object[] }).items[0]!).sort()).toEqual(['id', 'shared', 'startedAt']);
    const rest = ActivityIndex.parse((await get(user, '/index', { offset: 1 })).body);
    expect(rest).toEqual({
      items: [{ id: older, startedAt: '2026-11-01T07:00:00.000Z', shared: false }],
      nextOffset: null,
    });
    expect((await get(user, '/index', { limit: 0 })).status).toBe(400);
    expect((await get(user, '/index', { sport: 'run' })).status).toBe(400);

    expect((await remove(user, newer!)).status).toBe(204);
    expect(ActivityIndex.parse((await get(user, '/index')).body).items.map((a) => a.id)).toEqual([older]);
  });

  it("denies every route on another user's activity", async () => {
    const owner = await newUser();
    const other = await newUser();
    const [id] = await seed(owner, activityData());
    const tag = (await get(owner, `/${id}`)).headers['etag'] as string;

    expect(ActivityList.parse((await get(other, '')).body).items).toEqual([]);
    expect((await get(other, `/${id}`)).status).toBe(404);
    expect((await patch(other, id!, { title: 'Hijacked' }, tag)).status).toBe(404);
    expect((await remove(other, id!)).status).toBe(404);

    const body = Activity.parse((await get(owner, `/${id}`)).body);
    expect(body).toMatchObject({ version: 1, title: 'Morning run' });
  });
});
