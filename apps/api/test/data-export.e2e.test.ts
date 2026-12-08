// Data export end to end (task 0.13c) against the LOCAL Supabase stack with Storage: the worker's ZIP holds every
// user-owned table and every Storage object of the user and nothing of another user; an export expires; account
// deletion removes the user's exports.
import { randomUUID } from 'node:crypto';

import { createDatabase, type Database } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { unzipSync, strFromU8 } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runPendingDeletions } from '../src/account-deletion/purge.js';
import { authUserDeleter } from '../src/account-deletion/auth-admin.js';
import { type ExportDeps, ORPHAN_GRACE_MS, runExports, sweepOrphans } from '../src/data-export/build.js';
import { EXPORT_BUCKET, EXPORTED_TABLES, exportObjectPath } from '../src/data-export/inventory.js';
import { deleteUserObjects, supabaseStorage } from '../src/storage/storage.js';
import { seedActivity, seedDiary, seedStrength, seedThresholds } from './activity-fixtures.js';
import { deleteUser, localAuth, newUser } from './local-supabase.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: data export e2e tests need `db:start` + `db:reset`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const WORKER_URL = 'postgresql://enduva_worker_login:enduva-local-worker@127.0.0.1:54322/postgres';
/** A second bucket, as later tasks add (activity files, meal photos), to prove every bucket is exported. */
const FILES_BUCKET = 'e2e-export-files';

describe.skipIf(auth === undefined)('data export (e2e, local Supabase)', () => {
  let admin: Database;
  let deps: ExportDeps;
  const users: string[] = [];
  const projectUrl = () => auth!.issuer.replace(/\/auth\/v1$/, '');

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    deps = {
      db: createDatabase({ connectionString: WORKER_URL, max: 2 }),
      storage: supabaseStorage(projectUrl(), auth.secretKey),
    };
    const response = await fetch(`${projectUrl()}/storage/v1/bucket`, {
      method: 'POST',
      headers: {
        apikey: auth.secretKey,
        authorization: `Bearer ${auth.secretKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: FILES_BUCKET, name: FILES_BUCKET, public: false }),
    });
    // 400/409: it exists from an earlier run.
    await response.body?.cancel();
  });

  afterAll(async () => {
    for (const userId of users) await deleteUserObjects(deps.storage, userId).catch(() => undefined);
    await Promise.allSettled(users.map((userId) => deleteUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), deps?.db.$client.end()]);
  });

  /** A user with a row in every exported table (a custom exercise among them) and two Storage objects. */
  async function fullUser(): Promise<string> {
    const { userId, sessionId } = await newUser(auth!);
    users.push(userId);
    await admin.execute(sql`insert into app.profiles (user_id, display_name) values (${userId}, 'Export test')`);
    await admin.execute(sql`insert into app.user_settings (user_id) values (${userId})`);
    await admin.execute(sql`insert into app.entitlements (user_id, tier, source) values (${userId}, 'free', 'manual')`);
    await admin.execute(
      sql`insert into app.consents (user_id, purpose, consent_version) values (${userId}, 'health_data', 'v1')`,
    );
    await admin.execute(
      sql`insert into app.devices (user_id, kind, auth_session_id) values (${userId}, 'web', ${sessionId})`,
    );
    await admin.execute(
      sql`insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
          values (${userId}, 'de.enduva.web', 'secret-ciphertext')`,
    );
    await admin.execute(
      sql`insert into app.sync_mutations (user_id, mutation_id, entity_id, op, status, reason)
          values (${userId}, gen_random_uuid(), gen_random_uuid(), 'delete', 'rejected', 'unknown_entity')`,
    );
    const activityId = await seedActivity(admin, userId);
    await seedThresholds(admin, userId);
    await seedStrength(admin, userId);
    await seedDiary(admin, userId);
    await admin.execute(sql`insert into app.activity_imports (user_id, time_zone) values (${userId}, 'UTC')`);
    await admin.execute(
      sql`insert into app.privacy_zones (user_id, label, center_lat, center_lng, radius_m)
          values (${userId}, 'Home', 52.52, 13.4, 300)`,
    );
    await admin.execute(
      sql`insert into app.activity_shares (activity_id, user_id, token, include_route, include_heart_rate)
          values (${activityId}, ${userId}, ${`secret_share_token_${userId.replaceAll('-', '')}`}, false, false)`,
    );
    const { rows: exercise } = await admin.execute<{ id: string }>(
      sql`insert into app.exercises (owner_user_id, type, equipment) values (${userId}, 'weight_reps', 'none')
          returning id`,
    );
    await admin.execute(
      sql`insert into app.exercise_translations (exercise_id, locale, name)
          values (${exercise[0]!.id}, 'de', 'Eigene Übung')`,
    );
    await admin.execute(
      sql`insert into app.hevy_connections (user_id, api_key_ciphertext, webhook_token_hash)
          values (${userId}, 'secret-hevy-ciphertext', encode(sha256('webhook-token'::bytea), 'hex'))`,
    );
    await admin.execute(
      sql`insert into app.hevy_workouts (user_id, hevy_workout_id, workout_id, hevy_updated_at)
          values (${userId}, 'hevy-workout-1', gen_random_uuid(), now())`,
    );
    await admin.execute(
      sql`insert into app.hevy_exercises (user_id, template_id, exercise_id) values (${userId}, '79D0BB3A', gen_random_uuid())`,
    );
    await admin.execute(
      sql`insert into app.hevy_routines (user_id, hevy_routine_id, routine_id, routine_version, hevy_updated_at)
          values (${userId}, 'hevy-routine-1', gen_random_uuid(), 1, now())`,
    );
    const encoder = new TextEncoder();
    await deps.storage.upload(FILES_BUCKET, `${userId}/a.txt`, encoder.encode(`a of ${userId}`), 'text/plain');
    await deps.storage.upload(
      FILES_BUCKET,
      `${userId}/run/1.fit`,
      new Uint8Array([1, 2, 3]),
      'application/octet-stream',
    );
    return userId;
  }

  const requestExport = async (userId: string) =>
    (await admin.execute<{ id: string }>(sql`insert into app.data_exports (user_id) values (${userId}) returning id`))
      .rows[0]!.id;

  const exportRow = async (id: string) =>
    (
      await admin.execute<{ status: string; expires_in_hours: number | null }>(
        sql`select status, round(extract(epoch from expires_at - now()) / 3600)::int as expires_in_hours
            from app.data_exports where id = ${id}`,
      )
    ).rows[0];

  const run = () => runExports(deps, (error) => expect.fail(String(error)));

  it('exports every user-owned table and Storage object of the user, and nothing of another user', async () => {
    const [user, other] = [await fullUser(), await fullUser()];
    const id = await requestExport(user);
    await requestExport(other);

    expect((await run()).built).toBeGreaterThanOrEqual(2);
    expect(await exportRow(id)).toEqual({ status: 'ready', expires_in_hours: 24 });

    const zip = await deps.storage.download(EXPORT_BUCKET, exportObjectPath(user, id));
    expect(zip).toBeDefined();
    const entries = unzipSync(zip!);
    const names = Object.keys(entries).sort();
    expect(names).toEqual(
      [
        'manifest.json',
        ...EXPORTED_TABLES.map((table) => `data/${table}.json`),
        `files/${FILES_BUCKET}/a.txt`,
        `files/${FILES_BUCKET}/run/1.fit`,
      ].sort(),
    );
    // The user's rows of each table, by its owner column; exercise translations by their exercise.
    const ownerColumn = (table: string) => (table === 'exercises' ? 'owner_user_id' : 'user_id');
    const owned = (table: string) =>
      table === 'exercise_translations'
        ? sql`exercise_id in (select id from app.exercises where owner_user_id = ${user})`
        : sql`${sql.identifier(ownerColumn(table))} = ${user}`;
    for (const table of EXPORTED_TABLES) {
      const rows = JSON.parse(strFromU8(entries[`data/${table}.json`]!)) as Record<string, unknown>[];
      const { rows: count } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier('app')}.${sql.identifier(table)} where ${owned(table)}`,
      );
      expect(rows.length, table).toBe(count[0]!.n);
      expect(rows.length, table).toBeGreaterThan(0);
      if (table !== 'exercise_translations')
        expect(new Set(rows.map((row) => row[ownerColumn(table)])), table).toEqual(new Set([user]));
    }
    // Only the custom exercise and its translation, although the worker can read the global library too.
    const { rows: library } = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.exercises where owner_user_id is null`,
    );
    expect(library[0]!.n).toBeGreaterThan(0);
    const exercises = JSON.parse(strFromU8(entries['data/exercises.json']!)) as { id: string }[];
    const translations = JSON.parse(strFromU8(entries['data/exercise_translations.json']!)) as Record<
      string,
      unknown
    >[];
    expect(exercises).toHaveLength(1);
    expect(translations.map((row) => [row['exercise_id'], row['name']])).toEqual([[exercises[0]!.id, 'Eigene Übung']]);
    // The Apple token row is exported, its ciphertext isn't.
    const appleRows = JSON.parse(strFromU8(entries['data/apple_tokens.json']!)) as Record<string, unknown>[];
    expect(appleRows.map((row) => row['client_id'])).toEqual(['de.enduva.web']);
    expect(strFromU8(entries['data/apple_tokens.json']!)).not.toContain('secret-ciphertext');
    // The Hevy connection row is exported, its encrypted key and webhook token hash aren't.
    const hevy = strFromU8(entries['data/hevy_connections.json']!);
    expect(JSON.parse(hevy)).toHaveLength(1);
    expect(hevy).not.toContain('secret-hevy-ciphertext');
    expect(hevy).not.toContain('webhook_token_hash');
    // The activity share row is exported, its live capability URL token isn't.
    expect(strFromU8(entries['data/activity_shares.json']!)).not.toContain('secret_share_token_');
    expect(strFromU8(entries[`files/${FILES_BUCKET}/a.txt`]!)).toBe(`a of ${user}`);
    expect(entries[`files/${FILES_BUCKET}/run/1.fit`]).toEqual(new Uint8Array([1, 2, 3]));
    expect(strFromU8(entries['manifest.json']!)).not.toContain(other);
  });

  it('expires a finished export: the ZIP is deleted and the row marked expired', async () => {
    const user = await fullUser();
    const id = await requestExport(user);
    await run();
    expect(await exportRow(id)).toMatchObject({ status: 'ready' });

    await admin.execute(sql`update app.data_exports set expires_at = now() - interval '1 second' where id = ${id}`);
    expect((await run()).expired).toBeGreaterThanOrEqual(1);
    expect(await exportRow(id)).toMatchObject({ status: 'expired' });
    expect(await deps.storage.download(EXPORT_BUCKET, exportObjectPath(user, id))).toBeUndefined();
  });

  it('removes the ZIP of a build that failed after Storage kept the upload, retrying a failed removal', async () => {
    const user = await fullUser();
    const id = await requestExport(user);
    const path = exportObjectPath(user, id);
    // Storage keeps the upload but the call fails (e.g. the answer timed out), and the first removal fails too.
    let removals = 0;
    const flaky = {
      ...deps.storage,
      upload: async (...args: Parameters<typeof deps.storage.upload>) => {
        await deps.storage.upload(...args);
        throw new Error('upload answer lost');
      },
      remove: async (...args: Parameters<typeof deps.storage.remove>) => {
        removals += 1;
        if (removals === 1) throw new Error('Storage unavailable');
        return deps.storage.remove(...args);
      },
    };
    const errors: unknown[] = [];
    await runExports({ db: deps.db, storage: flaky }, (error) => errors.push(error));
    expect(errors.map(String)).toContain('Error: upload answer lost');
    const failedRow = async () =>
      (
        await admin.execute<{ status: string; cleanup_due: boolean }>(
          sql`select status, expires_at is not null as cleanup_due from app.data_exports where id = ${id}`,
        )
      ).rows[0];
    expect(await failedRow()).toEqual({ status: 'failed', cleanup_due: true });
    expect(await deps.storage.download(EXPORT_BUCKET, path)).toBeDefined();

    // The next run's cleanup scan removes it and takes the row off the scan.
    await run();
    expect(await deps.storage.download(EXPORT_BUCKET, path)).toBeUndefined();
    expect(await failedRow()).toEqual({ status: 'failed', cleanup_due: false });
  });

  it('sweeps ZIPs that no ready export owns once they are older than the grace period, and keeps the ready one', async () => {
    const user = await fullUser();
    const id = await requestExport(user);
    await run();
    expect(await exportRow(id)).toMatchObject({ status: 'ready' });
    // An upload that committed after its build was given up, and an object that no export path describes.
    const orphan = exportObjectPath(user, randomUUID());
    const junk = `${user}/notes.txt`;
    for (const path of [orphan, junk])
      await deps.storage.upload(EXPORT_BUCKET, path, new Uint8Array([1]), 'text/plain');

    // Within the grace period nothing goes: a build may still be about to mark its upload ready.
    await sweepOrphans(deps);
    expect((await deps.storage.listObjects(EXPORT_BUCKET, user)).sort()).toEqual(
      [exportObjectPath(user, id), orphan, junk].sort(),
    );

    // Past it, only the ready export's ZIP stays.
    expect(await sweepOrphans(deps, Date.now() + ORPHAN_GRACE_MS + 60_000)).toBeGreaterThanOrEqual(2);
    expect(await deps.storage.listObjects(EXPORT_BUCKET, user)).toEqual([exportObjectPath(user, id)]);
  });

  it('removes finished and pending exports with the account', async () => {
    const user = await fullUser();
    const ready = await requestExport(user);
    await run();
    const pending = await requestExport(user);
    await admin.execute(sql`insert into app.account_deletions (user_id) values (${user})`);

    const purgeDeps = {
      db: deps.db,
      deleteAuthUser: authUserDeleter(projectUrl(), auth!.secretKey),
      deleteObjects: (userId: string) => deleteUserObjects(deps.storage, userId),
      revokeAppleToken: async () => undefined,
    };
    expect((await runPendingDeletions(purgeDeps, (_userId, error) => expect.fail(String(error)))).failed).toEqual([]);

    expect(await exportRow(ready)).toBeUndefined();
    expect(await exportRow(pending)).toBeUndefined();
    expect(await deps.storage.listObjects(EXPORT_BUCKET, user)).toEqual([]);
    expect(await deps.storage.listObjects(FILES_BUCKET, user)).toEqual([]);
    await admin.execute(sql`delete from app.account_deletions where user_id = ${user}`);
  });
});
