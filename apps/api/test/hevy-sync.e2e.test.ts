// The `hevy-sync` job end to end (#293) against the LOCAL Supabase stack, as the worker role, and a fake of Hevy's API
// (test/hevy-fake.ts) serving the recorded fixtures (test/fixtures/hevy): the initial import with paging, exercise
// mapping and dedup, incremental updates and deletes, the consent gate and Hevy's failures.
import { readFileSync } from 'node:fs';

import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { HevyApiError } from '../src/hevy/hevy-api.js';
import { encryptApiKey, hevyConfig } from '../src/hevy/hevy-config.js';
import { handleHevySyncJob, runHevySync } from '../src/hevy/sync.js';
import { type FakeHevy, startFakeHevy } from './hevy-fake.js';
import { deleteUser, localAuth, newUser } from './local-supabase.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: Hevy e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
const KEY = 'hevy-sync-key';

type Json = Record<string, unknown>;
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`fixtures/hevy/${name}`, import.meta.url), 'utf8')) as Json[];
const [PUSH, CORE] = fixture('workouts.json') as [Json, Json];
const TEMPLATES = fixture('exercise_templates.json');

/** `count` more one-exercise workouts on the days before the fixtures, so the import pages. */
const olderWorkouts = (count: number): Json[] =>
  Array.from({ length: count }, (_, i) => {
    const day = new Date(Date.UTC(2026, 10, 27 - i, 6));
    return {
      ...CORE,
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      title: `Older ${i}`,
      start_time: day.toISOString(),
      end_time: new Date(day.getTime() + 30 * 60_000).toISOString(),
      updated_at: day.toISOString(),
    };
  });

describe.skipIf(auth === undefined)('Hevy sync job (e2e, local Supabase, fake Hevy)', () => {
  let hevy: FakeHevy;
  let admin: Database;
  let worker: Database;
  let deps: Parameters<typeof runHevySync>[0];
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    hevy = await startFakeHevy();
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
    const config = hevyConfig({ HEVY_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 5), HEVY_API_URL: hevy.url })!;
    deps = { db: worker, config };
  });

  afterAll(async () => {
    await hevy?.close();
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  beforeEach(() => {
    if (hevy === undefined) return;
    Object.assign(hevy, { status: undefined, workouts: [], events: [] });
    hevy.calls.length = 0;
    hevy.keys.clear();
    hevy.keys.add(KEY);
    hevy.templates = new Map(TEMPLATES.map((t) => [t['id'] as string, t]));
  });

  /** A user with a profile, a Hevy connection and, if `consent`, the health-data consent. */
  async function connectedUser(consent = true): Promise<string> {
    const { userId } = await newUser(auth!);
    users.push(userId);
    await admin.execute(
      sql`insert into app.profiles (user_id, locale, time_zone) values (${userId}, 'en', 'Europe/Berlin')`,
    );
    if (consent)
      await admin.execute(
        sql`insert into app.consents (user_id, purpose, consent_version) values (${userId}, 'health_data', 'v1')`,
      );
    await admin.execute(
      sql`insert into app.hevy_connections (user_id, api_key_ciphertext, webhook_token_hash)
          values (${userId}, ${encryptApiKey(deps.config, userId, KEY)}, encode(sha256('t'::bytea), 'hex'))`,
    );
    return userId;
  }

  const connection = async (userId: string) =>
    (
      await admin.execute<{ imported: boolean; synced: boolean; error: string | null }>(
        sql`select imported_at is not null as imported, synced_at is not null as synced, sync_error as error
            from app.hevy_connections where user_id = ${userId}`,
      )
    ).rows[0];

  /** The user's live Hevy workouts by Hevy id: title, exercise slugs or custom names, and set kinds. */
  async function imported(userId: string) {
    const { rows } = await admin.execute<{ hevy_id: string; id: string; title: string; source: string; live: boolean }>(
      sql`select m.hevy_workout_id as hevy_id, w.id, w.title, w.source, w.deleted_at is null as live
          from app.hevy_workouts m join app.workouts w on w.id = m.workout_id
          where m.user_id = ${userId} order by w.started_at desc`,
    );
    return rows;
  }

  async function exercisesOf(workoutId: string) {
    const { rows } = await admin.execute<{ exercise: string; custom: boolean; kinds: string[]; group: number | null }>(
      sql`select coalesce(e.slug, t.name) as exercise, e.owner_user_id is not null as custom, we.superset_group as group,
                 array(select s.kind from app.workout_sets s where s.workout_exercise_id = we.id and s.deleted_at is null
                       order by s.sort_order) as kinds
          from app.workout_exercises we join app.exercises e on e.id = we.exercise_id
            left join app.exercise_translations t on t.exercise_id = e.id and e.owner_user_id is not null
          where we.workout_id = ${workoutId} and we.deleted_at is null order by we.sort_order`,
    );
    return rows;
  }

  it('waits for the health-data consent without calling Hevy', async () => {
    const userId = await connectedUser(false);
    hevy.workouts = [PUSH];
    expect(await runHevySync(deps, { userId })).toBe('consent_required');
    expect(hevy.calls).toEqual([]);
    expect(await imported(userId)).toEqual([]);
    expect(await connection(userId)).toEqual({ imported: false, synced: false, error: null });
  });

  it('imports every workout page by page, mapping exercises onto the library or custom ones, once', async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH, CORE, ...olderWorkouts(10)];
    expect(await runHevySync(deps, { userId })).toBe('imported');
    expect(hevy.calls.filter((c) => c.path.startsWith('/v1/workouts')).map((c) => c.path)).toEqual([
      '/v1/workouts?page=1&pageSize=10',
      '/v1/workouts?page=2&pageSize=10',
    ]);
    // Only the custom exercise's template is fetched: the others are library exercises.
    expect(hevy.calls.filter((c) => c.path.startsWith('/v1/exercise_templates')).map((c) => c.path)).toEqual([
      '/v1/exercise_templates/2f5c1a1e-8f0b-4a6a-9b8f-1c2d3e4f5a6b',
    ]);
    expect(hevy.calls.every((c) => c.apiKey === KEY)).toBe(true);
    const workouts = await imported(userId);
    expect(workouts).toHaveLength(12);
    expect(workouts.every((w) => w.source === 'hevy' && w.live)).toBe(true);
    expect(workouts.slice(0, 2).map((w) => w.title)).toEqual(['Push Day 💪', 'Core']);
    expect(await exercisesOf(workouts[0]!.id)).toEqual([
      {
        exercise: 'barbell-bench-press-medium-grip',
        custom: false,
        group: null,
        kinds: ['warmup', 'normal', 'failure'],
      },
      { exercise: 'side-lateral-raise', custom: false, group: 0, kinds: ['normal', 'drop'] },
      { exercise: 'Landmine Press', custom: true, group: 0, kinds: ['normal'] },
    ]);
    expect(await exercisesOf(workouts[1]!.id)).toEqual([
      { exercise: 'plank', custom: false, group: null, kinds: ['normal'] },
    ]);
    const { rows: custom } = await admin.execute<{ type: string; primary: string[]; locale: string }>(
      sql`select e.type, e.primary_muscles as primary, t.locale from app.exercises e
          join app.exercise_translations t on t.exercise_id = e.id where e.owner_user_id = ${userId}`,
    );
    expect(custom).toEqual([{ type: 'weight_reps', primary: ['shoulders'], locale: 'en' }]);
    // The loads of the new workouts are recomputed.
    const { rows: recompute } = await admin.execute(
      sql`select from_date::text from app.training_load_recompute where user_id = ${userId}`,
    );
    expect(recompute).toHaveLength(1);
    expect(await connection(userId)).toEqual({ imported: true, synced: true, error: null });

    // A second run reads the events since the first: nothing changed, nothing is written twice.
    hevy.calls.length = 0;
    expect(await runHevySync(deps, { userId })).toBe('synced');
    expect(hevy.calls.map((c) => c.path.split('?')[0])).toEqual(['/v1/workouts/events']);
    expect(await imported(userId)).toEqual(workouts);
  });

  it('applies updates and deletes from the events, and keeps a workout deleted in Enduva deleted', async () => {
    const userId = await connectedUser();
    const older = olderWorkouts(1)[0]!;
    hevy.workouts = [PUSH, CORE, older];
    expect(await runHevySync(deps, { userId })).toBe('imported');
    const [push, core, old] = await imported(userId);
    // The user deletes it in Enduva (any writer takes the sync sequence first).
    await withWorkerTx(worker, userId, async (tx) => {
      await tx.execute(sql`select app.sync_begin()`);
      await tx.execute(sql`update app.workouts set deleted_at = now() where id = ${old!.id}`);
    });

    const later = new Date(Date.now() + 60_000).toISOString();
    const pushExercises = PUSH['exercises'] as Json[];
    hevy.events = [
      // Newest first, like Hevy: the stale version below must not win.
      {
        at: later,
        event: {
          type: 'updated',
          workout: { ...PUSH, title: 'Push Day (edited)', updated_at: later, exercises: pushExercises.slice(0, 1) },
        },
      },
      { at: later, event: { type: 'deleted', id: CORE['id'], deleted_at: later } },
      { at: later, event: { type: 'updated', workout: { ...older, title: 'Revived?', updated_at: later } } },
      { at: later, event: { type: 'updated', workout: { ...PUSH, title: 'Stale', updated_at: PUSH['updated_at'] } } },
    ];
    expect(await runHevySync(deps, { userId })).toBe('synced');
    const after = await imported(userId);
    expect(after.map((w) => [w.id, w.title, w.live])).toEqual([
      [push!.id, 'Push Day (edited)', true],
      [core!.id, 'Core', false],
      [old!.id, old!.title, false],
    ]);
    expect((await exercisesOf(push!.id)).map((e) => e.exercise)).toEqual(['barbell-bench-press-medium-grip']);
    // The deleted workout's exercises and sets are tombstones too.
    const { rows } = await admin.execute<{ live: number }>(
      sql`select count(*)::int as live from app.workout_exercises where workout_id = ${core!.id} and deleted_at is null`,
    );
    expect(rows[0]!.live).toBe(0);
  });

  it('records a refused key, retries Hevy being down, and skips a user without a connection', async () => {
    const userId = await connectedUser();
    hevy.keys.clear();
    expect(await runHevySync(deps, { userId })).toBe('invalid_key');
    expect(await connection(userId)).toMatchObject({ imported: false, error: 'invalid_key' });

    hevy.keys.add(KEY);
    hevy.status = 503;
    await expect(runHevySync(deps, { userId })).rejects.toBeInstanceOf(HevyApiError);
    expect(await connection(userId)).toMatchObject({ error: 'unavailable' });
    // pg-boss retries; after the last attempt the job completes with the error recorded.
    const report: unknown[] = [];
    const job = { data: { userId }, retryCount: 0, retryLimit: 1 };
    await expect(handleHevySyncJob(deps, job, (e) => report.push(e))).rejects.toThrow('Hevy sync attempt failed');
    expect(await handleHevySyncJob(deps, { ...job, retryCount: 1 }, (e) => report.push(e))).toBe('unavailable');
    expect(report).toHaveLength(2);

    hevy.status = undefined;
    expect(await runHevySync(deps, { userId })).toBe('imported');
    expect(await connection(userId)).toEqual({ imported: true, synced: true, error: null });

    await admin.execute(sql`delete from app.hevy_connections where user_id = ${userId}`);
    expect(await runHevySync(deps, { userId })).toBe('not_connected');
  });
});
