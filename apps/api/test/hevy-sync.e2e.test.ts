// The `hevy-sync` job end to end (#293) against the LOCAL Supabase stack, as the worker role, and a fake of Hevy's API
// (test/hevy-fake.ts) serving the recorded fixtures (test/fixtures/hevy): the initial import with paging, exercise
// mapping and dedup, incremental updates and deletes, the consent gate and Hevy's failures.
import { readFileSync } from 'node:fs';

import { createDatabase, type Database, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HevyApiError } from '../src/hevy/hevy-api.js';
import { encryptApiKey, hevyConfig } from '../src/hevy/hevy-config.js';
import { handleHevySyncJob, HevySyncAttemptFailed, runHevySync } from '../src/hevy/sync.js';
import { tombstoneChildren } from '../src/strength/entities.js';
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
    Object.assign(hevy, { status: undefined, workouts: [], events: [], onRequest: undefined });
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
    // The full list, then the events since the import started (none here).
    expect(hevy.calls.filter((c) => c.path.startsWith('/v1/workouts')).map((c) => c.path.split('&since')[0])).toEqual([
      '/v1/workouts?page=1&pageSize=10',
      '/v1/workouts?page=2&pageSize=10',
      '/v1/workouts/events?page=1&pageSize=10',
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
    // Both have an AI analysis (#520): an update in Hevy keeps it, a delete removes it.
    for (const workout of [push!, core!])
      await admin.execute(
        sql`insert into app.workout_analyses (workout_id, user_id, status, text, prompt, model_id, locale)
            values (${workout.id}, ${userId}, 'ready', 'Good work.', 'workout-analysis@1', 'fixture-model', 'en')`,
      );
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
    const { rows: analyses } = await admin.execute<{ workout_id: string }>(
      sql`select workout_id from app.workout_analyses where user_id = ${userId}`,
    );
    expect(analyses).toEqual([{ workout_id: push!.id }]);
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
  const PAGE_1 = '/v1/workouts?page=1&pageSize=10';
  const PAGE_2 = '/v1/workouts?page=2&pageSize=10';
  const paths = () => hevy.calls.map((c) => c.path);
  const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('imports an unchanged workout shifted onto page one by a deletion during the initial import', async () => {
    const userId = await connectedUser();
    const older = olderWorkouts(10);
    hevy.workouts = [PUSH, CORE, ...older];
    hevy.onRequest = (path) => {
      if (path !== PAGE_2) return;
      hevy.onRequest = undefined;
      // Removing Core moves Older 8 from page two to page one without changing the page count.
      hevy.workouts = [PUSH, ...older];
      const now = new Date().toISOString();
      hevy.events = [{ at: now, event: { type: 'deleted', id: CORE['id'], deleted_at: now } }];
    };

    expect(await runHevySync(deps, { userId })).toBe('imported');
    const workouts = await imported(userId);
    expect(workouts.filter((w) => w.live).map((w) => w.hevy_id)).toEqual(hevy.workouts.map((w) => w['id']));
    expect(workouts.filter((w) => !w.live).map((w) => w.hevy_id)).toEqual([CORE['id']]);
    expect(paths().filter((path) => path.startsWith('/v1/workouts?'))).toEqual([PAGE_1, PAGE_2, PAGE_1, PAGE_2]);
  });

  it('fetches nothing more once the consent is withdrawn, which waits for the page in flight', async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH, CORE, ...olderWorkouts(10)];
    let withdrawal: Promise<unknown> | undefined;
    let withdrawnInFlight: boolean | undefined;
    hevy.onRequest = async (path) => {
      if (path !== PAGE_1) return;
      let withdrawn = false;
      withdrawal = admin
        .execute(sql`update app.consents set revoked_at = now() where user_id = ${userId} and revoked_at is null`)
        .then(() => (withdrawn = true));
      await tick(200);
      withdrawnInFlight = withdrawn;
    };
    expect(await runHevySync(deps, { userId })).toBe('consent_required');
    await withdrawal;
    // The step holding page 1 holds the consent lock: the withdrawal waited for it, and page 2 was never asked for.
    expect(withdrawnInFlight).toBe(false);
    expect(paths()).toContain(PAGE_1);
    expect(paths()).not.toContain(PAGE_2);
    expect(await imported(userId)).toHaveLength(10);
    expect(await connection(userId)).toEqual({ imported: false, synced: false, error: null });
  });

  it('stops quietly when the connection is replaced during a run, leaving the new one untouched', async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH, CORE, ...olderWorkouts(10)];
    let reconnect: Promise<unknown> | undefined;
    hevy.onRequest = (path) => {
      if (path !== PAGE_1) return;
      // Disconnect and connect again (a new webhook token, so a new connection), while page 1 is in flight.
      reconnect = (async () => {
        await admin.execute(sql`delete from app.hevy_connections where user_id = ${userId}`);
        await admin.execute(
          sql`insert into app.hevy_connections (user_id, api_key_ciphertext, webhook_token_hash)
              values (${userId}, ${encryptApiKey(deps.config, userId, KEY)}, encode(sha256('u'::bytea), 'hex'))`,
        );
      })();
    };
    expect(await runHevySync(deps, { userId })).toBe('not_connected');
    await reconnect;
    expect(paths()).not.toContain(PAGE_2);
    const { rows } = await admin.execute(
      sql`select imported_at, synced_at, events_since, sync_error from app.hevy_connections where user_id = ${userId}`,
    );
    expect(rows).toEqual([{ imported_at: null, synced_at: null, events_since: null, sync_error: null }]);
  });

  it("keeps the first attempt's checkpoint, so a retry reconciles a delete of an already imported workout", async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH, CORE, ...olderWorkouts(10)];
    hevy.onRequest = (path) => {
      if (path === PAGE_2) hevy.status = 503;
    };
    await expect(runHevySync(deps, { userId })).rejects.toBeInstanceOf(HevyApiError);
    const core = (await imported(userId)).find((w) => w.title === 'Core')!;
    expect(core.live).toBe(true);

    // Deleted in Hevy before the retry: the full list no longer has it, only the events do.
    Object.assign(hevy, { status: undefined, onRequest: undefined });
    hevy.workouts = hevy.workouts.filter((w) => w['id'] !== CORE['id']);
    const now = new Date().toISOString();
    hevy.events = [{ at: now, event: { type: 'deleted', id: CORE['id'], deleted_at: now } }];
    expect(await runHevySync(deps, { userId })).toBe('imported');
    const after = await imported(userId);
    expect(after).toHaveLength(12);
    expect(after.filter((w) => !w.live).map((w) => w.id)).toEqual([core.id]);
  });

  it('decides on a workout under the writer lock, so a device delete meanwhile leaves no live children', async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH];
    expect(await runHevySync(deps, { userId })).toBe('imported');
    const [push] = await imported(userId);

    // Hevy edits it, adding an exercise whose template is fetched while the worker writes; the user deletes it then.
    const landmine = TEMPLATES.find((t) => t['id'] === '2f5c1a1e-8f0b-4a6a-9b8f-1c2d3e4f5a6b')!;
    const template = { ...landmine, id: 'new-template', title: 'Zercher Hold Variation' };
    hevy.templates.set('new-template', template);
    const later = new Date(Date.now() + 60_000).toISOString();
    const pushExercises = PUSH['exercises'] as Json[];
    const exercise = { ...pushExercises[2]!, exercise_template_id: 'new-template', title: 'Zercher Hold Variation' };
    const edited = { ...PUSH, updated_at: later, exercises: [...pushExercises, exercise] };
    hevy.events = [{ at: later, event: { type: 'updated', workout: edited } }];
    let deviceDelete: Promise<unknown> | undefined;
    hevy.onRequest = async (path) => {
      if (path !== '/v1/exercise_templates/new-template') return;
      deviceDelete = withWorkerTx(worker, userId, async (tx) => {
        await tx.execute(sql`select app.sync_begin()`);
        await tx.execute(sql`update app.workouts set deleted_at = now() where id = ${push!.id}`);
        await tombstoneChildren(tx, { workoutId: push!.id });
      });
      // It commits now unless the worker holds the writer lock (then it waits for the worker's commit).
      await Promise.race([deviceDelete, tick(300)]);
    };
    expect(await runHevySync(deps, { userId })).toBe('synced');
    await deviceDelete;
    expect((await imported(userId)).map((w) => w.live)).toEqual([false]);
    expect(await exercisesOf(push!.id)).toEqual([]);
  });

  it('imports each workout once when two attempts of a user overlap, and stops an aborted attempt', async () => {
    const userId = await connectedUser();
    hevy.workouts = [PUSH, CORE, ...olderWorkouts(10)];
    expect(await Promise.all([runHevySync(deps, { userId }), runHevySync(deps, { userId })])).toEqual([
      'imported',
      'imported',
    ]);
    expect(await imported(userId)).toHaveLength(12);
    const { rows } = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.workouts where user_id = ${userId}`,
    );
    expect(rows[0]!.n).toBe(12);

    // pg-boss aborts an expired attempt: no further request or write, and no error recorded.
    const other = await connectedUser();
    hevy.calls.length = 0;
    const controller = new AbortController();
    hevy.onRequest = (path) => {
      if (path === PAGE_1) controller.abort();
    };
    const job = { data: { userId: other }, retryCount: 3, retryLimit: 3, signal: controller.signal };
    await expect(handleHevySyncJob(deps, job, () => undefined)).rejects.toBeInstanceOf(HevySyncAttemptFailed);
    await tick(100);
    expect(paths()).toEqual([PAGE_1]);
    expect(await imported(other)).toEqual([]);
    expect(await connection(other)).toEqual({ imported: false, synced: false, error: null });
  });

  it.each(['checkpoint', 'error status'])(
    'skips the %s when cancelled while waiting for the connection',
    async (write) => {
      const userId = await connectedUser();
      if (write === 'error status')
        await admin.execute(
          sql`update app.hevy_connections set api_key_ciphertext = 'unreadable', sync_error = 'unavailable'
            where user_id = ${userId}`,
        );
      const controller = new AbortController();
      let attempt: ReturnType<typeof runHevySync> | undefined;
      await admin.transaction(async (tx) => {
        await tx.execute(sql`select from app.hevy_connections where user_id = ${userId} for update`);
        const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        attempt = runHevySync(deps, { userId }, { signal: controller.signal, lastAttempt: true });
        void attempt.catch(() => undefined);
        try {
          await expect
            .poll(async () => {
              const { rows: blocked } = await admin.execute<{ waiting: boolean }>(
                sql`select exists (select from pg_stat_activity
                  where ${rows[0]!.pid} = any(pg_blocking_pids(pid)) and query like '%app.hevy_connections%') as waiting`,
              );
              return blocked[0]?.waiting;
            })
            .toBe(true);
        } finally {
          controller.abort();
        }
      });
      await expect(attempt).rejects.toBe(controller.signal.reason);
      const { rows } = await admin.execute(
        sql`select imported_at, synced_at, events_since, sync_error from app.hevy_connections where user_id = ${userId}`,
      );
      expect(rows).toEqual([
        {
          imported_at: null,
          synced_at: null,
          events_since: null,
          sync_error: write === 'error status' ? 'unavailable' : null,
        },
      ]);
      expect(paths()).toEqual([]);
    },
  );

  it('shares one deadline across template lookups for the whole workout page', async () => {
    const userId = await connectedUser();
    const [exercise] = CORE['exercises'] as Json[];
    const first = 'custom-template-first';
    const second = 'custom-template-second';
    const templatePath = (id: string) => `/v1/exercise_templates/${id}`;
    const custom = (workout: Json, id: string) => ({
      ...workout,
      exercises: [{ ...exercise, title: id, exercise_template_id: id }],
    });
    hevy.workouts = [custom(PUSH, first), custom(CORE, second)];
    for (const id of [first, second]) hevy.templates.set(id, { id, title: id });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    hevy.onRequest = (path) => {
      if (path === templatePath(second)) deadline.abort();
    };
    try {
      await expect(runHevySync(deps, { userId })).rejects.toMatchObject({ kind: 'unavailable' });
      expect(timeout).toHaveBeenNthCalledWith(1, 15_000);
    } finally {
      timeout.mockRestore();
    }
    expect(paths()).toEqual([PAGE_1, templatePath(first), templatePath(second)]);
    expect(await imported(userId)).toEqual([]);
    expect(await connection(userId)).toEqual({ imported: false, synced: false, error: 'unavailable' });
  });
});
