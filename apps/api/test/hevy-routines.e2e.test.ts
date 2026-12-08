// The Hevy routine import end to end (#487) against the LOCAL Supabase stack and a fake of Hevy's API (test/hevy-fake.ts)
// serving the recorded routines page (test/fixtures/hevy/routines.json): routines with their exercises, sets and order,
// exercises mapped like the workout import, no duplicates on a second import, and routines edited or deleted in Enduva
// left alone.
import { readFileSync } from 'node:fs';

import { RoutineList } from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { type FakeHevy, startFakeHevy } from './hevy-fake.js';
import { deleteUser, LOCAL_POOLER_URL, localAuth, newUser, type Session } from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: Hevy e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const KEY = 'hevy-routines-key';

type Json = Record<string, unknown>;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`fixtures/hevy/${name}`, import.meta.url), 'utf8'));
const [UPPER, CARDIO] = (fixture('routines.json') as { routines: Json[] }).routines as [Json, Json];
const TEMPLATES = fixture('exercise_templates.json') as Json[];

describe.skipIf(auth === undefined)('Hevy routine import (e2e, local Supabase, fake Hevy)', () => {
  let hevy: FakeHevy;
  let app: NestExpressApplication;
  let admin: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    hevy = await startFakeHevy();
    app = await createTestApp(
      testEnv({
        DATABASE_URL: LOCAL_POOLER_URL,
        AUTH_ISSUER: auth.issuer,
        HEVY_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
        HEVY_API_URL: hevy.url,
        API_PUBLIC_URL: 'https://api.example.test',
      }),
    );
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([app?.close(), hevy?.close()]);
    if (users.length > 0) {
      await admin.execute(
        sql`delete from pgboss.job where name = 'hevy-sync' and data ->> 'userId' = any(${`{${users.join(',')}}`})`,
      );
      await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    }
    await admin?.$client.end();
  });

  beforeEach(() => {
    if (hevy === undefined) return;
    Object.assign(hevy, { status: undefined, routines: [UPPER, CARDIO], onRequest: undefined });
    hevy.failing.clear();
    hevy.calls.length = 0;
    hevy.keys.clear();
    hevy.keys.add(KEY);
    hevy.templates = new Map(TEMPLATES.map((t) => [t['id'] as string, t]));
  });

  const bearer = (session: Session) => ({ authorization: `Bearer ${session.accessToken}` });
  const importRoutines = (session: Session) =>
    http(app).post('/v1/integrations/hevy/routines/import').set(bearer(session));

  async function connectedUser(): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    const res = await http(app).put('/v1/integrations/hevy').set(bearer(session)).send({ apiKey: KEY });
    expect(res.status).toBe(200);
    hevy.calls.length = 0;
    return session;
  }

  const routines = async (session: Session) =>
    RoutineList.parse((await http(app).get('/v1/routines').set(bearer(session))).body).items;

  /** Each exercise of a routine as its library slug, or the custom exercise's name. */
  async function exerciseNames(ids: readonly string[]): Promise<string[]> {
    const { rows } = await admin.execute<{ id: string; name: string }>(
      sql`select e.id, coalesce(e.slug, t.name) as name from app.exercises e
            left join app.exercise_translations t on t.exercise_id = e.id and e.owner_user_id is not null
          where e.id = any(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return ids.map((id) => rows.find((row) => row.id === id)?.name ?? '?');
  }

  it('imports every routine with its exercises, sets and order, and names what it dropped', async () => {
    const session = await connectedUser();
    const res = await importRoutines(session);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({
      created: 2,
      updated: 0,
      unchanged: 0,
      skipped: [],
      dropped: [{ name: 'Cardio Finisher', features: ['custom_metric', 'folder', 'limits'] }],
    });

    const [upper, cardio] = await routines(session);
    expect(upper).toMatchObject({ name: 'Upper Body 💪', notes: null, folderId: null });
    expect(await exerciseNames(upper!.exercises.map((e) => e.exerciseId))).toEqual([
      'barbell-bench-press-medium-grip',
      'side-lateral-raise',
      // Hevy's template of a custom exercise names it.
      'Landmine Press',
    ]);
    expect(upper!.exercises.map((e) => [e.supersetGroup, e.restS, e.notes, e.sets.map((s) => s.kind)])).toEqual([
      [null, 120, 'Focus on form. Go down to 90 degrees.', ['warmup', 'normal', 'drop']],
      [0, 60, null, ['normal']],
      [0, null, null, ['failure']],
    ]);
    expect(upper!.exercises[1]!.sets[0]).toMatchObject({ reps: 12, repsMax: 15, weightKg: 10 });
    expect(cardio).toMatchObject({ name: 'Cardio Finisher', folderId: null });
    // An unknown template becomes a custom exercise named by Hevy's title, like in the workout import.
    expect(await exerciseNames(cardio!.exercises.map((e) => e.exerciseId))).toEqual(['Stair Machine', 'plank']);
    expect(cardio!.exercises[0]).toMatchObject({ restS: null, sets: [{ durationS: 600 }] });
  });

  it('creates no duplicates on a second import and updates routines changed in Hevy', async () => {
    const session = await connectedUser();
    await importRoutines(session);
    const first = await routines(session);
    hevy.calls.length = 0;
    const again = await importRoutines(session);
    expect(again.body).toMatchObject({ created: 0, updated: 0, unchanged: 2, skipped: [], dropped: [] });
    expect(await routines(session)).toEqual(first);
    // Mapped exercises need no template again.
    expect(hevy.calls.map((c) => c.path)).toEqual(['/v1/routines?page=1&pageSize=10']);

    hevy.routines = [{ ...UPPER, title: 'Upper Body v2', updated_at: '2026-12-01T12:00:00Z' }, CARDIO];
    const updated = await importRoutines(session);
    expect(updated.body).toMatchObject({ created: 0, updated: 1, unchanged: 1, skipped: [] });
    const after = await routines(session);
    expect(after.map((r) => [r.id, r.name])).toEqual([
      [first[0]!.id, 'Upper Body v2'],
      [first[1]!.id, 'Cardio Finisher'],
    ]);
  });

  it('leaves routines edited or deleted in Enduva alone', async () => {
    const session = await connectedUser();
    await importRoutines(session);
    const [upper, cardio] = await routines(session);
    const { id, version, ...data } = upper!;
    const edit = await http(app)
      .put(`/v1/routines/${id}`)
      .set(bearer(session))
      .set('if-match', `"${version}"`)
      .send({ ...data, name: 'My upper body' });
    expect(edit.status).toBe(200);
    const removed = await http(app)
      .delete(`/v1/routines/${cardio!.id}`)
      .set(bearer(session))
      .set('if-match', `"${cardio!.version}"`);
    expect(removed.status).toBe(204);

    // Unchanged in Hevy: nothing to apply.
    expect((await importRoutines(session)).body).toMatchObject({ unchanged: 2, skipped: [] });
    hevy.routines = [UPPER, CARDIO].map((r) => ({ ...r, updated_at: '2026-12-02T12:00:00Z' }));
    expect((await importRoutines(session)).body).toEqual({
      created: 0,
      updated: 0,
      unchanged: 0,
      skipped: [
        { name: 'Upper Body 💪', reason: 'edited' },
        { name: 'Cardio Finisher', reason: 'deleted' },
      ],
      dropped: [],
    });
    expect((await routines(session)).map((r) => r.name)).toEqual(['My upper body']);
  });

  it('reads every page of routines, however many', async () => {
    const session = await connectedUser();
    // 31 pages of 10: past the 30 an earlier version stopped at.
    hevy.routines = Array.from({ length: 305 }, (_, i) => ({
      id: `routine-${i}`,
      title: `Routine ${i}`,
      folder_id: null,
      updated_at: '2026-11-28T12:00:00Z',
      exercises: [],
    }));
    const res = await importRoutines(session);
    expect(res.body).toMatchObject({ created: 305, updated: 0, unchanged: 0 });
    expect(hevy.calls.at(-1)?.path).toBe('/v1/routines?page=31&pageSize=10');
    expect(await routines(session)).toHaveLength(305);
  });

  it('fails before writing anything when Hevy has more routines than one import reads', async () => {
    const session = await connectedUser();
    hevy.routines = Array.from({ length: 1001 }, (_, i) => ({
      id: `routine-${i}`,
      title: `Routine ${i}`,
      updated_at: '2026-11-28T12:00:00Z',
      exercises: [],
    }));
    const res = await importRoutines(session);
    expect([res.status, res.body.code]).toEqual([409, 'hevy_routine_limit']);
    // Page 1 says 101 pages: no further page is read.
    expect(hevy.calls.map((c) => c.path)).toEqual(['/v1/routines?page=1&pageSize=10']);
    expect(await routines(session)).toEqual([]);
  });

  it('fetches no template for a routine it will skip, so that template can’t fail the import', async () => {
    const session = await connectedUser();
    await importRoutines(session);
    const [upper] = await routines(session);
    const { id, version, ...data } = upper!;
    const edit = await http(app)
      .put(`/v1/routines/${id}`)
      .set(bearer(session))
      .set('if-match', `"${version}"`)
      .send({ ...data, name: 'My upper body' });
    expect(edit.status).toBe(200);
    // Hevy adds an exercise to the routine edited in Enduva, and its template request would fail.
    const newExercise = {
      index: 9,
      title: 'Cable Fly (Custom)',
      exercise_template_id: 'NEW00001',
      sets: [{ index: 0, type: 'normal', reps: 12 }],
    };
    hevy.routines = [
      { ...UPPER, updated_at: '2026-12-03T12:00:00Z', exercises: [...(UPPER['exercises'] as Json[]), newExercise] },
      { ...CARDIO, title: 'Cardio Finisher v2', updated_at: '2026-12-03T12:00:00Z' },
    ];
    hevy.failing.add('/v1/exercise_templates/NEW00001');
    hevy.calls.length = 0;

    const res = await importRoutines(session);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ updated: 1, skipped: [{ name: 'Upper Body 💪', reason: 'edited' }] });
    expect(hevy.calls.map((c) => c.path)).toEqual(['/v1/routines?page=1&pageSize=10']);
    expect((await routines(session)).map((r) => r.name)).toEqual(['My upper body', 'Cardio Finisher v2']);
  });

  it('asks Hevy nothing while it holds the sync writer lock or the connection lock', async () => {
    const session = await connectedUser();
    // Each Hevy request checks that neither row is locked by the import's write transaction.
    const locked: string[] = [];
    hevy.onRequest = async (path) => {
      for (const table of ['sync_state', 'hevy_connections'])
        try {
          await admin.transaction((tx) =>
            tx.execute(
              sql`select from ${sql.identifier('app')}.${sql.identifier(table)}
                  where user_id = ${session.userId} for update nowait`,
            ),
          );
        } catch {
          locked.push(`${table} during ${path}`);
        }
    };
    const res = await importRoutines(session);
    expect(res.body).toMatchObject({ created: 2 });
    // The routine page, then the two templates without a mapping (one known to Hevy, one not).
    expect(hevy.calls.map((c) => c.path)).toEqual([
      '/v1/routines?page=1&pageSize=10',
      '/v1/exercise_templates/2f5c1a1e-8f0b-4a6a-9b8f-1c2d3e4f5a6b',
      '/v1/exercise_templates/6C8B3F2A',
    ]);
    expect(locked).toEqual([]);
  });

  it('needs a connection, and reports Hevy refusing the key or being down', async () => {
    const session = await newUser(auth!);
    users.push(session.userId);
    expect((await importRoutines(session)).body).toMatchObject({ code: 'hevy_not_connected' });

    const connected = await connectedUser();
    hevy.status = 503;
    const down = await importRoutines(connected);
    expect([down.status, down.body.code]).toEqual([503, 'hevy_unavailable']);
    hevy.status = undefined;
    hevy.keys.clear();
    const refused = await importRoutines(connected);
    expect([refused.status, refused.body.code]).toEqual([400, 'hevy_key_invalid']);
    expect(await routines(connected)).toEqual([]);
  });
});
