// Account deletion end to end (task 0.13b) against the LOCAL Supabase stack: `DELETE /v1/me`, then the worker's purge.
// Nothing of the deleted user remains (every `app` table with a `user_id`, Auth user and sessions), a job queued
// before the deletion never runs, and another user's data is untouched.
import { createDatabase, type Database, type VerifiedClaims, withUserTx } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authUserDeleter } from '../src/account-deletion/auth-admin.js';
import { type PurgeDeps, RetryBackoff, runPendingDeletions, withActiveUser } from '../src/account-deletion/purge.js';
import { ensureDeletionMarker } from '../src/account-deletion/reconcile.js';
import { createFirstProfile } from '../src/auth/account-status.js';
import { AuthAdminError } from '../src/auth/supabase-auth.js';
import { deleteUserObjects, supabaseStorage } from '../src/storage/storage.js';
import { seedActivity, seedDiary, seedStrength, seedThresholds } from './activity-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  AUTH_DATABASE_URL,
  localAuth,
  newUser,
  removeTestUser,
  type Session,
  WORKER_URL,
} from './local-supabase.js';
import { loggedEvents } from './privacy-log-fixtures.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: account deletion e2e tests need `db:start` + `db:reset`');

describe.skipIf(auth === undefined)('account deletion (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let api: Database;
  let authDb: Database;
  let deps: PurgeDeps;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth.issuer }));
    authDb = createDatabase({ connectionString: AUTH_DATABASE_URL, max: 1 });
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    api = createDatabase({ connectionString: API_URL, max: 2 });
    deps = {
      db: createDatabase({ connectionString: WORKER_URL, max: 2 }),
      deleteAuthUser: authUserDeleter(auth.issuer.replace(/\/auth\/v1$/, ''), auth.secretKey),
      deleteObjects: (userId) =>
        deleteUserObjects(supabaseStorage(auth.issuer.replace(/\/auth\/v1$/, ''), auth.secretKey), userId),
      // Apple's side is covered by apple.e2e.test.ts; here the stored token only has to go with the account.
      revokeAppleToken: () => Promise.resolve(),
    };
  });

  afterAll(async () => {
    await app?.close();
    if (users.length > 0) {
      const ids = sql.join(
        users.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      await admin.execute(sql`delete from pgboss.job where (data ->> 'userId')::uuid in (${ids})`);
      await admin.execute(sql`delete from app.account_deletions where user_id in (${ids})`);
      await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
    }
    await Promise.all([admin?.$client.end(), api?.$client.end(), deps?.db.$client.end(), authDb?.$client.end()]);
  });

  async function user(): Promise<Session> {
    const session = await newUser(auth!);
    users.push(session.userId);
    return session;
  }

  const getMe = (session: Session) => http(app).get('/v1/me').set('authorization', `Bearer ${session.accessToken}`);
  const deleteMe = (session: Session, body?: unknown) => {
    const req = http(app).delete('/v1/me').set('authorization', `Bearer ${session.accessToken}`);
    return body === undefined ? req : req.send(body as object);
  };

  /** A full account: profile and settings (first request), a device for its session, a consent, an entitlement, a
   * job queued for it that would run in an hour and a finished one with output. Returns the jobs' IDs. */
  async function fillAccount(session: Session): Promise<string[]> {
    expect((await getMe(session)).status).toBe(200);
    const { rows: devices } = await admin.execute<{ id: string }>(
      sql`insert into app.devices (user_id, kind, auth_session_id) values (${session.userId}, 'web', ${session.sessionId})
          returning id`,
    );
    // An ended session of another device, and a Watch session's stored refresh token (ADR-0010).
    await admin.execute(
      sql`insert into app.ended_sessions (session_id, user_id) values (gen_random_uuid(), ${session.userId})`,
    );
    await admin.execute(
      sql`insert into app.device_session_secrets (device_id, user_id, auth_session_id, refresh_token_ciphertext)
          values (${devices[0]!.id}, ${session.userId}, gen_random_uuid(), 'v1.stand-in')`,
    );
    await admin.execute(
      sql`insert into app.consents (user_id, purpose, consent_version) values (${session.userId}, 'health_data', 'v1')`,
    );
    await admin.execute(
      sql`insert into app.entitlements (user_id, tier, source) values (${session.userId}, 'premium', 'manual')`,
    );
    await admin.execute(sql`insert into app.data_exports (user_id) values (${session.userId})`);
    await admin.execute(
      sql`insert into app.device_links (user_id, auth_session_id, code_hash)
          values (${session.userId}, ${session.sessionId}, encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
    );
    await admin.execute(
      sql`insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
          values (${session.userId}, 'de.enduva.app', 'ciphertext')`,
    );
    await admin.execute(
      sql`insert into app.hevy_connections (user_id, api_key_ciphertext, webhook_token_hash)
          values (${session.userId}, 'ciphertext', encode(sha256('webhook-token'::bytea), 'hex'))`,
    );
    await admin.execute(
      sql`insert into app.hevy_workouts (user_id, hevy_workout_id, workout_id, hevy_updated_at)
          values (${session.userId}, 'hevy-workout-1', gen_random_uuid(), now())`,
    );
    await admin.execute(
      sql`insert into app.hevy_exercises (user_id, template_id, exercise_id) values (${session.userId}, '79D0BB3A', gen_random_uuid())`,
    );
    await admin.execute(
      sql`insert into app.hevy_routines (user_id, hevy_routine_id, routine_id, routine_version, hevy_updated_at)
          values (${session.userId}, 'hevy-routine-1', gen_random_uuid(), 1, now())`,
    );
    await admin.execute(sql`insert into app.sync_state (user_id, last_seq) values (${session.userId}, 1)`);
    await admin.execute(
      sql`insert into app.sync_mutations (user_id, mutation_id, entity_id, op, status, reason)
          values (${session.userId}, gen_random_uuid(), gen_random_uuid(), 'delete', 'rejected', 'unknown_entity')`,
    );
    const activityId = await seedActivity(admin, session.userId);
    // Populate the derived record index through the stream trigger so the purge checks its cascade too.
    await admin.execute(
      sql`update app.activity_streams set best_efforts = '[{"distanceM":1000,"elapsedS":240}]'::jsonb
          where activity_id = ${activityId} and user_id = ${session.userId}`,
    );
    await seedThresholds(admin, session.userId);
    await seedStrength(admin, session.userId);
    await seedDiary(admin, session.userId);
    await admin.execute(sql`insert into app.activity_imports (user_id, time_zone) values (${session.userId}, 'UTC')`);
    await admin.execute(
      sql`insert into app.privacy_zones (user_id, label, center_lat, center_lng, radius_m)
          values (${session.userId}, 'Home', 52.52, 13.4, 300)`,
    );
    await admin.execute(
      sql`insert into app.activity_shares (activity_id, user_id, token, include_route, include_heart_rate)
          values (${activityId}, ${session.userId}, ${`deletion_test_token_${session.userId.replaceAll('-', '')}`}, false, false)`,
    );
    await admin.execute(
      sql`insert into app.training_load_recompute (user_id, from_date) values (${session.userId}, '2026-01-01')`,
    );
    await admin.execute(
      sql`insert into app.workout_load_backfill (user_id) values (${session.userId}) on conflict do nothing`,
    );
    await admin.execute(
      sql`insert into app.training_load_rebuild (user_id) values (${session.userId}) on conflict do nothing`,
    );
    // An earlier health-data purge's marker (issue #212).
    await admin.execute(
      sql`insert into app.health_data_purges (user_id, purged_before) values (${session.userId}, now() - interval '1 day')`,
    );
    const data = JSON.stringify({ userId: session.userId });
    const { rows } = await admin.execute<{ id: string }>(
      sql`insert into pgboss.job (name, data, state, start_after, output)
          values ('smoke', ${data}::jsonb, 'created', now() + interval '1 hour', null),
                 ('smoke', ${data}::jsonb, 'completed', now(), '{"result": "personal"}'::jsonb)
          returning id`,
    );
    return rows.map((row) => row.id);
  }

  /**
   * Rows per `app` table that has a `user_id` (the deletion log and operator suspensions aside: a suspended account is
   * refused), so tables added later are covered too.
   */
  async function rowsOf(userId: string): Promise<Record<string, number>> {
    const { rows: tables } = await admin.execute<{ table: string }>(
      sql`select table_name::text as table from information_schema.columns
          where table_schema = 'app' and column_name = 'user_id'
            and table_name not in ('account_deletions', 'account_suspensions') order by 1`,
    );
    const counts: Record<string, number> = {};
    for (const { table } of tables) {
      const { rows } = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from ${sql.identifier('app')}.${sql.identifier(table)} where user_id = ${userId}`,
      );
      counts[table] = rows[0]!.n;
    }
    const { rows } = await authDb.execute<{ users: number; sessions: number }>(
      sql`select (select count(*)::int from auth.users where id = ${userId}) as users,
                 (select count(*)::int from auth.sessions where user_id = ${userId}) as sessions`,
    );
    const { rows: jobs } = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from pgboss.job where data ->> 'userId' = ${userId}::text`,
    );
    return { ...counts, 'auth.users': rows[0]!.users, 'auth.sessions': rows[0]!.sessions, 'pgboss.job': jobs[0]!.n };
  }

  const jobsLeft = async (ids: string[]) =>
    (
      await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from pgboss.job where id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      )
    ).rows[0]!.n;

  it('deletes everything of the user, their jobs included, and leaves another user alone', async () => {
    const [doomed, other] = [await user(), await user()];
    const [doomedJobs, otherJobs] = [await fillAccount(doomed), await fillAccount(other)];
    // A job of the deleted user that is running during the purge.
    const { rows: running } = await admin.execute<{ id: string }>(
      sql`insert into pgboss.job (name, data, state, output)
          values ('smoke', ${JSON.stringify({ userId: doomed.userId })}::jsonb, 'active', '{"partial": "personal"}'::jsonb)
          returning id`,
    );
    const runningJob = running[0]!.id;
    const otherBefore = await rowsOf(other.userId);
    expect(Object.entries(otherBefore).filter(([, n]) => n === 0)).toEqual([]);

    // Only the explicit confirmation deletes.
    for (const body of [undefined, {}, { confirmation: 'delete' }])
      expect((await deleteMe(doomed, body)).body).toMatchObject({ status: 400, code: 'bad_request' });

    const accepted = await deleteMe(doomed, { confirmation: 'DELETE' });
    expect(accepted.status).toBe(202);
    expect(accepted.text).toBe('');
    // Recorded outside the main database first, so a restore can't bring the account back (G1.3).
    // In the privacy event log once, committed with the marker.
    expect((await loggedEvents(deps.db, doomed.userId)).map((event) => event.type)).toEqual(['account_deletion']);
    // Refused at once: its device is revoked, and the account is disabled before any data is gone.
    expect((await getMe(doomed)).body).toMatchObject({ status: 401, code: 'device_revoked' });

    const completed = async () =>
      (
        await admin.execute<{ completed: boolean }>(
          sql`select completed_at is not null as completed from app.account_deletions where user_id = ${doomed.userId}`,
        )
      ).rows;
    const purge = () => runPendingDeletions(deps, (_userId, error) => expect.fail(String(error)));

    // First run: everything goes but the running job, which keeps its row for its worker with nothing but the user
    // ID. The deletion stays pending while it exists.
    const first = await purge();
    expect(first.failed).toEqual([]);
    expect(first.waiting).toContain(doomed.userId);
    expect(await completed()).toEqual([{ completed: false }]);
    // The queued job can't run and the finished one keeps no payload: both are gone.
    expect(await jobsLeft(doomedJobs)).toBe(0);
    const { rows: kept } = await admin.execute(
      sql`select state::text, data, output from pgboss.job where id = ${runningJob}`,
    );
    expect(kept).toEqual([{ state: 'active', data: { userId: doomed.userId }, output: null }]);

    // The job ends meanwhile, writing output (or pg-boss fails it, keeping a payload). The next run removes it and
    // completes the deletion.
    await admin.execute(
      sql`update pgboss.job set state = 'failed', data = ${JSON.stringify({ userId: doomed.userId, secret: 'x' })}::jsonb,
                 output = '{"late": "personal"}'::jsonb
          where id = ${runningJob}`,
    );
    const second = await purge();
    expect(second).toEqual({ failed: [], waiting: [] });
    expect(await completed()).toEqual([{ completed: true }]);

    const left = await rowsOf(doomed.userId);
    expect(Object.keys(left)).toEqual(
      expect.arrayContaining(['profiles', 'devices', 'consents', 'auth.users', 'pgboss.job']),
    );
    expect(Object.values(left).every((n) => n === 0)).toBe(true);
    expect(await jobsLeft([runningJob])).toBe(0);
    // A device that was offline during the deletion still gets the wipe signal with its unexpired token.
    expect((await getMe(doomed)).body).toMatchObject({ status: 401, code: 'device_revoked' });
    let ran = false;
    expect(await withActiveUser(deps.db, doomed.userId, () => Promise.resolve((ran = true)))).toBeUndefined();
    expect(ran).toBe(false);

    expect(await rowsOf(other.userId)).toEqual(otherBefore);
    expect(await jobsLeft(otherJobs)).toBe(2);
    expect((await getMe(other)).status).toBe(200);
    expect(await withActiveUser(deps.db, other.userId, () => Promise.resolve('ran'))).toBe('ran');
  });

  it("doesn't let a purge that keeps failing hold up the deletions behind it", async () => {
    const [failing, plain] = [await user(), await user()];
    for (const session of [failing, plain]) expect((await getMe(session)).status).toBe(200);
    await admin.execute(
      sql`insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
          values (${failing.userId}, 'de.enduva.app', 'ciphertext')`,
    );
    expect((await deleteMe(failing, { confirmation: 'DELETE' })).status).toBe(202);
    expect((await deleteMe(plain, { confirmation: 'DELETE' })).status).toBe(202);
    // Apple is down for the first user's revocation; one deletion per run, so the failing one fills the batch.
    const appleDown: PurgeDeps = {
      ...deps,
      revokeAppleToken: (userId) =>
        userId === failing.userId ? Promise.reject(new Error('Apple down')) : Promise.resolve(),
    };
    const backoff = new RetryBackoff();
    const failed: string[] = [];
    for (let run = 0; run < 5; run++)
      await runPendingDeletions(appleDown, (userId) => failed.push(userId), { backoff, limit: 1 });
    const completed = async (userId: string) =>
      (
        await admin.execute<{ done: boolean }>(
          sql`select completed_at is not null as done from app.account_deletions where user_id = ${userId}`,
        )
      ).rows[0]?.done;
    expect(await completed(plain.userId)).toBe(true);
    expect(await completed(failing.userId)).toBe(false);
    // Tried once, then backed off; its token is still there for the retry.
    expect(failed.filter((userId) => userId === failing.userId)).toHaveLength(1);
    expect((await rowsOf(failing.userId))['apple_tokens']).toBe(1);
    await runPendingDeletions(deps, (_userId, error) => expect.fail(String(error)));
    expect(await completed(failing.userId)).toBe(true);
  });

  it('answers 503 and stores nothing when Auth refuses the deletion mark', async () => {
    const session = await user();
    await fillAccount(session);
    // Auth answers the session check but fails the admin update that marks the deletion.
    const failing = await createTestApp(testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth!.issuer }), {
      wrapAuth: (real) =>
        new Proxy(real, {
          get: (target, property, receiver) =>
            property === 'updateUser'
              ? () => Promise.reject(new AuthAdminError(503))
              : (Reflect.get(target, property, receiver) as unknown),
        }),
    });
    try {
      const res = await http(failing)
        .delete('/v1/me')
        .set('authorization', `Bearer ${session.accessToken}`)
        .send({ confirmation: 'DELETE' });
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ code: 'auth_unavailable' });
    } finally {
      await failing.close();
    }
    expect(await loggedEvents(deps.db, session.userId)).toEqual([]);
    const { rows } = await admin.execute<{ deletions: number; revoked: number }>(
      sql`select (select count(*)::int from app.account_deletions where user_id = ${session.userId}) as deletions,
                 (select count(*)::int from app.devices where user_id = ${session.userId} and revoked_at is not null)
                   as revoked`,
    );
    expect(rows[0]).toEqual({ deletions: 0, revoked: 0 });
    expect((await getMe(session)).status).toBe(200);
  });

  it('keeps the purge pending on a 404 that is no `user_not_found`', async () => {
    const session = await user();
    // An issuer instead of the project URL: the Admin API path is wrong and answers a generic 404.
    const wrongUrl = authUserDeleter(auth!.issuer, auth!.secretKey);
    await expect(wrongUrl(session.userId)).rejects.toMatchObject({ name: 'AuthAdminError', status: 404 });
    expect((await rowsOf(session.userId))['auth.users']).toBe(1);
    // A user that is really gone counts as deleted, so a retried purge completes.
    await deps.deleteAuthUser(session.userId);
    await expect(deps.deleteAuthUser(session.userId)).resolves.toBeUndefined();
  });

  // ADR-0002 → Session check, ADR-0010: a first request that created the profile but hadn't committed when the deletion
  // was recorded leaves no row behind. Recording the deletion takes the account lock the first request holds, so it
  // waits for that commit, and the purge after it removes the profile.
  it('leaves no profile behind from a first request still open across the deletion', async () => {
    const session = await user();
    const claims: VerifiedClaims = { sub: session.userId, role: 'authenticated', session_id: session.sessionId };
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const insertedOnce = new Promise<void>((resolve) => (inserted = resolve));
    const firstRequest = withUserTx(api, claims, async (tx) => {
      await createFirstProfile(tx);
      inserted();
      await released;
    });
    await insertedOnce;
    // As the worker records a deletion it finds at Auth.
    let recorded = false;
    const marker = ensureDeletionMarker(deps.db, session.userId).then(() => (recorded = true));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(recorded).toBe(false);
    release();
    await firstRequest;
    await marker;
    expect((await runPendingDeletions(deps, (_userId, error) => expect.fail(String(error)))).failed).toEqual([]);
    const left = await rowsOf(session.userId);
    expect(Object.values(left).every((n) => n === 0)).toBe(true);
  });
});
