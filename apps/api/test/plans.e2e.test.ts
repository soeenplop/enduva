// Training plans (task 4.1) against the LOCAL Supabase stack: the REST round trip of plans and sessions (move, skip,
// reopen), owner-only access, and completion matching: a synced activity or workout completes the matching session,
// deleting it reopens the session, an edit that no longer fits moves the link, and the manual link and unlink.
import { randomUUID } from 'node:crypto';

import {
  type ActivityData,
  ActivityDuplicates,
  consentVersions,
  type PlanCreate,
  PlannedSession,
  PlannedSessionList,
  type PlannedSessionData,
  SyncPushResponse,
  TrainingPlan,
  TrainingPlanDetail,
  TrainingPlanList,
  type WorkoutData,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activityData } from './activity-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: plans e2e tests need `db:start` + `db:reset`');

const NO_TARGETS = { durationS: null, distanceM: null, zone: null, workout: null };
const session = (overrides: Partial<PlannedSessionData> = {}): PlannedSessionData => ({
  date: '2026-11-20',
  sortOrder: 0,
  title: null,
  notes: null,
  targets: NO_TARGETS,
  routineId: null,
  kind: 'endurance',
  sport: 'run',
  ...overrides,
});
const plan = (overrides: Partial<PlanCreate> = {}): PlanCreate => ({
  name: 'Half marathon',
  goal: 'Sub 1:45',
  focus: 'hybrid',
  startDate: '2026-11-16',
  endDate: '2026-12-13',
  sessions: [],
  ...overrides,
});
const workoutData = (overrides: Partial<WorkoutData> = {}): WorkoutData => ({
  routineId: null,
  title: 'Push A',
  startedAt: '2026-11-21T17:00:00.000Z',
  endedAt: '2026-11-21T18:00:00.000Z',
  timeZone: 'Europe/Berlin',
  notes: null,
  source: 'web',
  recordingMode: 'none',
  healthkitSaveOwner: 'none',
  healthkitStatus: null,
  healthkitWorkoutUuid: null,
  avgHeartRate: null,
  maxHeartRate: null,
  energyKcal: null,
  rpe: null,
  ...overrides,
});

describe.skipIf(auth === undefined)('plans API (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  const created: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    app = await createTestApp(
      testEnv({
        DATABASE_URL: API_URL,
        AUTH_ISSUER: auth.issuer,
        SUPABASE_URL: auth.issuer.replace(/\/auth\/v1$/, ''),
        SUPABASE_SECRET_KEY: auth.secretKey,
      }),
    );
  });

  afterAll(async () => {
    await app?.close();
    await admin?.$client.end();
    await Promise.allSettled(created.map((userId) => removeTestUser(auth!, userId)));
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(): Promise<Session> {
    const user = await createUser(auth!);
    created.push(user.userId);
    const res = await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ source: 'web', granted: true, consentVersion: consentVersions.health_data });
    expect(res.status).toBe(200);
    return user;
  }
  const get = (user: Session, path: string) => http(app).get(path).set('authorization', bearer(user));
  const send = (user: Session, method: 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) =>
    http(app)
      [method](path)
      .set('authorization', bearer(user))
      .send(body as object);
  async function createPlan(user: Session, data: unknown): Promise<TrainingPlanDetail> {
    const res = await send(user, 'post', '/v1/plans', data);
    expect(res.status).toBe(201);
    return TrainingPlanDetail.parse(res.body);
  }
  async function sessionOf(user: Session, id: string): Promise<PlannedSession> {
    const res = await get(user, `/v1/planned-sessions/${id}`);
    expect(res.status).toBe(200);
    return PlannedSession.parse(res.body);
  }
  async function push(user: Session, entity: string, op: 'upsert' | 'delete', entityId: string, payload?: unknown) {
    // A delete is made against the first version.
    const mutation = {
      mutationId: randomUUID(),
      entity,
      entityId,
      op,
      ...(op === 'upsert' ? { payload } : { baseVersion: 1 }),
    };
    const res = await send(user, 'post', '/v1/sync/push', { mutations: [mutation] });
    expect(res.status).toBe(200);
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
  }
  async function pushActivity(user: Session, overrides: Partial<ActivityData> = {}): Promise<string> {
    const id = randomUUID();
    await push(user, 'activity', 'upsert', id, activityData(overrides));
    return id;
  }

  it('creates, reads, lists, changes and deletes plans and sessions, owner-only', async () => {
    const user = await newUser();
    expect((await send(user, 'post', '/v1/plans', { ...plan(), extra: 1 })).status).toBe(400);
    expect((await send(user, 'post', '/v1/plans', plan({ endDate: '2026-11-01' }))).status).toBe(400);
    expect((await send(user, 'post', '/v1/plans', plan({ endDate: '2027-11-20' }))).status).toBe(400);
    for (const bad of [
      session({ sport: null }),
      session({ kind: 'strength' }),
      session({ kind: 'rest', sport: null, targets: { ...NO_TARGETS, durationS: 600 } }),
      session({ routineId: randomUUID() }),
      session({ targets: { ...NO_TARGETS, zone: 6 } }),
    ])
      expect((await send(user, 'post', '/v1/plans', plan({ sessions: [bad] }))).status).toBe(400);

    const workout = {
      warmup: { durationS: 600, distanceM: null, target: { metric: 'heart_rate_zone', zone: 2, min: null, max: null } },
      blocks: [
        {
          iterations: 5,
          steps: [
            {
              purpose: 'work',
              durationS: null,
              distanceM: 1000,
              target: { metric: 'speed', zone: null, min: 4, max: 4.3 },
            },
            { purpose: 'recovery', durationS: 120, distanceM: null, target: null },
          ],
        },
      ],
      cooldown: null,
    };
    const detail = await createPlan(
      user,
      plan({
        sessions: [
          session({ date: '2026-11-18', title: 'Intervals', targets: { ...NO_TARGETS, zone: 4, workout } }),
          session({ date: '2026-11-17', kind: 'strength', sport: null, routineId: randomUUID() }),
          session({ date: '2026-11-19', kind: 'rest', sport: null }),
        ],
      }),
    );
    expect(detail).toMatchObject({ status: 'active', source: 'manual', name: 'Half marathon', focus: 'hybrid' });
    expect(detail.sessions.map((s) => [s.date, s.kind, s.status])).toEqual([
      ['2026-11-17', 'strength', 'planned'],
      ['2026-11-18', 'endurance', 'planned'],
      ['2026-11-19', 'rest', 'planned'],
    ]);
    expect(detail.sessions[1]!.targets).toEqual({ durationS: null, distanceM: null, zone: 4, workout });

    expect(TrainingPlanList.parse((await get(user, '/v1/plans')).body).items.map((p) => p.id)).toEqual([detail.id]);
    expect(TrainingPlanDetail.parse((await get(user, `/v1/plans/${detail.id}`)).body)).toEqual(detail);

    // Another user sees none of it.
    const other = await newUser();
    expect((await get(other, `/v1/plans/${detail.id}`)).status).toBe(404);
    expect((await get(other, `/v1/planned-sessions/${detail.sessions[0]!.id}`)).status).toBe(404);
    expect((await send(other, 'post', `/v1/plans/${detail.id}/sessions`, session())).status).toBe(404);
    expect((await send(other, 'delete', `/v1/plans/${detail.id}`)).status).toBe(404);
    expect(TrainingPlanList.parse((await get(other, '/v1/plans')).body).items).toEqual([]);

    // Plan edits; the range stays valid with the stored dates.
    expect((await send(user, 'patch', `/v1/plans/${detail.id}`, { endDate: '2026-11-01' })).status).toBe(400);
    expect((await send(user, 'patch', `/v1/plans/${detail.id}`, { source: 'ai' })).status).toBe(400);
    const renamed = await send(user, 'patch', `/v1/plans/${detail.id}`, { name: 'HM', goal: null });
    expect(renamed.status).toBe(200);
    expect(TrainingPlan.parse(renamed.body)).toMatchObject({ name: 'HM', goal: null, endDate: '2026-12-13' });

    // Adding a session, and the calendar's range query.
    const added = await send(user, 'post', `/v1/plans/${detail.id}/sessions`, session({ date: '2026-11-22' }));
    expect(added.status).toBe(201);
    const addedId = PlannedSession.parse(added.body).id;
    const range = await get(user, '/v1/planned-sessions').query({ from: '2026-11-18', to: '2026-11-22' });
    expect(PlannedSessionList.parse(range.body).items.map((s) => s.date)).toEqual([
      '2026-11-18',
      '2026-11-19',
      '2026-11-22',
    ]);
    expect((await get(user, '/v1/planned-sessions').query({ from: '2026-11-18', to: '2027-12-01' })).status).toBe(400);

    // Move, move back, skip, reopen; fields the kind doesn't take are refused.
    const moved = await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { date: '2026-11-23' });
    expect(PlannedSession.parse(moved.body)).toMatchObject({
      status: 'moved',
      date: '2026-11-23',
      originalDate: '2026-11-22',
    });
    const again = await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { date: '2026-11-24', sport: 'ride' });
    expect(PlannedSession.parse(again.body)).toMatchObject({
      status: 'moved',
      sport: 'ride',
      originalDate: '2026-11-22',
    });
    const back = await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { date: '2026-11-22' });
    expect(PlannedSession.parse(back.body)).toMatchObject({ status: 'planned', originalDate: null });
    const skipped = await send(user, 'patch', `/v1/planned-sessions/${addedId}`, {
      status: 'skipped',
      date: '2026-11-25',
    });
    expect(PlannedSession.parse(skipped.body)).toMatchObject({ status: 'skipped', originalDate: '2026-11-22' });
    const reopened = await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { status: 'planned' });
    expect(PlannedSession.parse(reopened.body).status).toBe('moved');
    expect((await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { status: 'moved' })).status).toBe(400);
    expect((await send(user, 'patch', `/v1/planned-sessions/${addedId}`, { routineId: randomUUID() })).status).toBe(
      400,
    );
    const strengthId = detail.sessions[0]!.id;
    expect((await send(user, 'patch', `/v1/planned-sessions/${strengthId}`, { sport: 'run' })).status).toBe(400);

    expect((await send(user, 'delete', `/v1/planned-sessions/${addedId}`)).status).toBe(204);
    expect((await get(user, `/v1/planned-sessions/${addedId}`)).status).toBe(404);
    expect((await send(user, 'delete', `/v1/plans/${detail.id}`)).status).toBe(204);
    expect((await get(user, `/v1/planned-sessions/${strengthId}`)).status).toBe(404);
  });

  it.each([
    ['Europe/Berlin', 'auto'],
    ['UTC', 'manual'],
  ] as const)('keeps the completion after editing the retained %s recording', async (timeZone, completionSource) => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session({ date: '2026-11-21' })] }));
    const first = await pushActivity(user, { startedAt: '2026-11-20T23:10:00Z' });
    const second = await pushActivity(user, { source: 'fit', timeZone, startedAt: '2026-11-20T23:10:05Z' });
    const id = detail.sessions[0]!.id;
    expect((await sessionOf(user, id)).completedActivityId).toBe(first);
    const path = '/v1/activities/duplicates';
    const pair = ActivityDuplicates.parse((await get(user, path)).body).pairs[0]!;
    expect(
      (
        await send(user, 'post', path, {
          keepId: second,
          keepTag: pair.recommended.tag,
          removeId: first,
          removeTag: pair.alternative.tag,
        })
      ).status,
    ).toBe(204);
    const activity = '/v1/activities/' + second;
    const current = await get(user, activity);
    const edit = await http(app)
      .patch(activity)
      .set('authorization', bearer(user))
      .set('if-match', current.headers['etag'] as string)
      .send({ title: 'New title' });
    expect(edit.status).toBe(200);
    expect(await sessionOf(user, id)).toMatchObject({ status: 'done', completedActivityId: second, completionSource });
  });

  it('completes the matching session when an activity is synced and reopens it when the activity is deleted', async () => {
    const user = await newUser();
    // 2026-11-20 07:30 UTC is 08:30 on the 20th in Berlin.
    const detail = await createPlan(
      user,
      plan({
        sessions: [
          session({ title: 'Easy', targets: { ...NO_TARGETS, durationS: 1800 } }),
          session({ title: 'Long', targets: { ...NO_TARGETS, durationS: 3600 }, sortOrder: 1 }),
          session({ date: '2026-11-21', title: 'Tomorrow' }),
        ],
      }),
    );
    const [easy, long, tomorrow] = detail.sessions;

    const activityId = await pushActivity(user, { durationS: 3500 });
    expect(await sessionOf(user, long!.id)).toMatchObject({
      status: 'done',
      completedActivityId: activityId,
      completedWorkoutId: null,
      completionSource: 'auto',
    });
    // A ride completes nothing; a second run takes the other session of the day, never tomorrow's.
    await pushActivity(user, { sport: 'ride' });
    const second = await pushActivity(user, { durationS: 1700 });
    expect(await sessionOf(user, easy!.id)).toMatchObject({ status: 'done', completedActivityId: second });
    await pushActivity(user);
    expect((await sessionOf(user, tomorrow!.id)).status).toBe('planned');

    // A linked session's day can't change while linked.
    expect((await send(user, 'patch', `/v1/planned-sessions/${long!.id}`, { date: '2026-11-22' })).status).toBe(409);
    expect((await send(user, 'patch', `/v1/planned-sessions/${long!.id}`, { status: 'skipped' })).status).toBe(409);
    expect((await send(user, 'patch', `/v1/planned-sessions/${long!.id}`, { title: 'Long run' })).status).toBe(200);

    // Deleting (REST) reopens the session; so does a sync delete.
    expect((await send(user, 'delete', `/v1/activities/${activityId}`)).status).toBe(204);
    expect(await sessionOf(user, long!.id)).toMatchObject({
      status: 'planned',
      completedActivityId: null,
      completionSource: null,
    });
    await push(user, 'activity', 'delete', second);
    expect((await sessionOf(user, easy!.id)).status).toBe('planned');
  });

  it('matches a moved session one day late and ignores inactive plans', async () => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session({ date: '2026-11-17' })] }));
    const id = detail.sessions[0]!.id;
    const moved = await send(user, 'patch', `/v1/planned-sessions/${id}`, { date: '2026-11-19' });
    expect(PlannedSession.parse(moved.body)).toMatchObject({ status: 'moved', originalDate: '2026-11-17' });

    const archived = await createPlan(user, plan({ sessions: [session({ date: '2026-11-20', sport: 'swim_pool' })] }));
    await send(user, 'patch', `/v1/plans/${archived.id}`, { status: 'archived' });
    await pushActivity(user, { sport: 'swim_pool', laps: [] });
    expect((await sessionOf(user, archived.sessions[0]!.id)).status).toBe('planned');
    // Not in the default calendar, but with its plan id.
    const calendar = await get(user, '/v1/planned-sessions').query({ from: '2026-11-20', to: '2026-11-20' });
    expect(PlannedSessionList.parse(calendar.body).items).toEqual([]);
    const byPlan = await get(user, '/v1/planned-sessions').query({
      from: '2026-11-20',
      to: '2026-11-20',
      planId: archived.id,
    });
    expect(PlannedSessionList.parse(byPlan.body).items).toHaveLength(1);

    // The run on the 20th completes the session moved to the 19th (one day late); unlinked, it is `moved` again.
    const late = await pushActivity(user);
    expect(await sessionOf(user, id)).toMatchObject({ status: 'done', completedActivityId: late });
    await send(user, 'delete', `/v1/activities/${late}`);
    expect(await sessionOf(user, id)).toMatchObject({ status: 'moved', originalDate: '2026-11-17' });
  });

  it('moves an automatic link when an edit no longer fits, keeps manual links, and links and unlinks by hand', async () => {
    const user = await newUser();
    const detail = await createPlan(
      user,
      plan({
        sessions: [session(), session({ sport: 'ride', sortOrder: 1 }), session({ kind: 'strength', sport: null })],
      }),
    );
    const find = (kind: string, sport: string | null) =>
      detail.sessions.find((s) => s.kind === kind && s.sport === sport);
    const [runSession, rideSession, strengthSession] = [
      find('endurance', 'run'),
      find('endurance', 'ride'),
      find('strength', null),
    ];
    const activityId = await pushActivity(user);
    expect((await sessionOf(user, runSession!.id)).completedActivityId).toBe(activityId);

    // Edited into a ride: the run session reopens and the ride session takes it.
    const current = await get(user, `/v1/activities/${activityId}`);
    const edit = await http(app)
      .patch(`/v1/activities/${activityId}`)
      .set('authorization', bearer(user))
      .set('if-match', current.headers.etag as string)
      .send({ sport: 'ride' });
    expect(edit.status).toBe(200);
    expect((await sessionOf(user, runSession!.id)).status).toBe('planned');
    expect(await sessionOf(user, rideSession!.id)).toMatchObject({ status: 'done', completedActivityId: activityId });

    // A manual link moves the activity's link and survives edits; kinds must match.
    expect(
      (
        await send(user, 'put', `/v1/planned-sessions/${strengthSession!.id}/completion`, {
          activityId,
          workoutId: null,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(user, 'put', `/v1/planned-sessions/${runSession!.id}/completion`, {
          activityId: randomUUID(),
          workoutId: null,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await send(user, 'put', `/v1/planned-sessions/${runSession!.id}/completion`, {
          activityId,
          workoutId: activityId,
        })
      ).status,
    ).toBe(400);
    const linked = await send(user, 'put', `/v1/planned-sessions/${runSession!.id}/completion`, {
      activityId,
      workoutId: null,
    });
    expect(PlannedSession.parse(linked.body)).toMatchObject({
      status: 'done',
      completedActivityId: activityId,
      completionSource: 'manual',
    });
    expect(await sessionOf(user, rideSession!.id)).toMatchObject({ status: 'planned', completedActivityId: null });

    // Unlinking reopens it, and a later edit doesn't link it again.
    const unlinked = await send(user, 'delete', `/v1/planned-sessions/${runSession!.id}/completion`);
    expect(PlannedSession.parse(unlinked.body)).toMatchObject({ status: 'planned', completedActivityId: null });
    const etag = (await get(user, `/v1/activities/${activityId}`)).headers.etag as string;
    await http(app)
      .patch(`/v1/activities/${activityId}`)
      .set('authorization', bearer(user))
      .set('if-match', etag)
      .send({ rpe: 7 });
    expect((await sessionOf(user, rideSession!.id)).status).toBe('planned');
    expect((await sessionOf(user, runSession!.id)).status).toBe('planned');
  });

  it('completes a strength session when a workout is synced, its routine first, and reopens it on delete', async () => {
    const user = await newUser();
    const routineId = randomUUID();
    const detail = await createPlan(
      user,
      plan({
        sessions: [
          session({ date: '2026-11-21', kind: 'strength', sport: null }),
          session({ date: '2026-11-21', kind: 'strength', sport: null, routineId, sortOrder: 1 }),
        ],
      }),
    );
    const [other, withRoutine] = detail.sessions;
    const workoutId = randomUUID();
    await push(user, 'workout', 'upsert', workoutId, workoutData({ routineId }));
    expect(await sessionOf(user, withRoutine!.id)).toMatchObject({
      status: 'done',
      completedWorkoutId: workoutId,
      completionSource: 'auto',
    });
    expect((await sessionOf(user, other!.id)).status).toBe('planned');

    await push(user, 'workout', 'delete', workoutId);
    expect(await sessionOf(user, withRoutine!.id)).toMatchObject({ status: 'planned', completedWorkoutId: null });

    // Linked by hand, then deleted over REST.
    const second = randomUUID();
    await push(
      user,
      'workout',
      'upsert',
      second,
      workoutData({ startedAt: '2026-11-25T17:00:00.000Z', endedAt: null }),
    );
    expect((await sessionOf(user, other!.id)).status).toBe('planned');
    const linked = await send(user, 'put', `/v1/planned-sessions/${other!.id}/completion`, {
      activityId: null,
      workoutId: second,
    });
    expect(PlannedSession.parse(linked.body)).toMatchObject({ completedWorkoutId: second, completionSource: 'manual' });
    expect((await send(user, 'delete', `/v1/workouts/${second}`)).status).toBe(204);
    expect((await sessionOf(user, other!.id)).status).toBe('planned');
  });
  it('makes a confirmed automatic link manual, so a later edit keeps it', async () => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session(), session({ sport: 'ride', sortOrder: 1 })] }));
    const runSession = detail.sessions.find((s) => s.sport === 'run')!;
    const rideSession = detail.sessions.find((s) => s.sport === 'ride')!;
    const activityId = await pushActivity(user);
    expect((await sessionOf(user, runSession.id)).completionSource).toBe('auto');

    const confirmed = await send(user, 'put', `/v1/planned-sessions/${runSession.id}/completion`, {
      activityId,
      workoutId: null,
    });
    expect(PlannedSession.parse(confirmed.body)).toMatchObject({
      completedActivityId: activityId,
      completionSource: 'manual',
    });

    const etag = (await get(user, `/v1/activities/${activityId}`)).headers.etag as string;
    const edit = await http(app)
      .patch(`/v1/activities/${activityId}`)
      .set('authorization', bearer(user))
      .set('if-match', etag)
      .send({ sport: 'ride' });
    expect(edit.status).toBe(200);
    expect(await sessionOf(user, runSession.id)).toMatchObject({ status: 'done', completedActivityId: activityId });
    expect((await sessionOf(user, rideSession.id)).status).toBe('planned');
  });

  it('takes the user’s feed lock before a manual link locks any row', async () => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session({ sport: 'ride' })] }));
    const activityId = await pushActivity(user);
    // Another writer of the user holds the feed lock, as a sync push does for its whole batch, and writes the activity
    // after the link started: that must not wait for the link (a deadlock if the link had locked the activity first).
    let started!: () => void;
    const linkStarted = new Promise<void>((resolve) => (started = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    let done = false;
    const holder = admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`select app.sync_begin()`);
      locked();
      await linkStarted;
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(done).toBe(false);
      await tx.execute(sql`set local lock_timeout = '2s'`);
      await tx.execute(sql`update app.activities set rpe = 5 where id = ${activityId}`);
    });
    await holding;
    const linking = send(user, 'put', `/v1/planned-sessions/${detail.sessions[0]!.id}/completion`, {
      activityId,
      workoutId: null,
    }).then((res) => {
      done = true;
      return res;
    });
    started();
    await holder;
    expect((await linking).status).toBe(200);
  });

  it('changes the title of a session whose stored targets no longer parse, keeping them (#605)', async () => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session()] }));
    const id = detail.sessions[0]!.id;
    // Only a row written outside the API can hold such targets.
    await admin.execute(sql`update app.planned_sessions set targets = '{"durationS": "long"}' where id = ${id}`);
    const res = await send(user, 'patch', `/v1/planned-sessions/${id}`, { title: 'Easy' });
    expect(res.status).toBe(200);
    // The answer is a valid session: the unreadable field reads as null, the readable ones stay.
    expect(PlannedSession.parse(res.body)).toMatchObject({ title: 'Easy', targets: { durationS: null } });
    expect((await sessionOf(user, id)).targets).toMatchObject({ durationS: null });
    const stored = await admin.execute<{ targets: unknown }>(
      sql`select targets from app.planned_sessions where id = ${id}`,
    );
    expect(stored.rows[0]!.targets).toEqual({ durationS: 'long' });
    // New targets are checked as always.
    expect((await send(user, 'patch', `/v1/planned-sessions/${id}`, { targets: { durationS: 'long' } })).status).toBe(
      400,
    );
  });

  it('never fails a sync on a stored session matching can’t read, and reopens sessions a failed unlink left done', async () => {
    const user = await newUser();
    const detail = await createPlan(user, plan({ sessions: [session()] }));
    // The database accepts any JSON object as targets: a nonnumeric duration in a stored session. Matching reads it
    // as no target, so it ties with the plan's session up to the day's order: placed after it, it loses, and the
    // session linked below is the readable one an edit can store again.
    await admin.execute(
      sql`insert into app.planned_sessions (user_id, plan_id, date, sort_order, kind, sport, targets)
          values (${user.userId}, ${detail.id}, '2026-11-20', 1, 'endurance', 'run', '{"durationS": "long"}')`,
    );
    const activityId = await pushActivity(user);
    const completed = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.planned_sessions where completed_activity_id = ${activityId}`,
    );
    expect(completed.rows[0]!.n).toBe(1);

    // An activity deleted while its session stayed linked (as if the unlink had failed): reads show it reopened
    // without writing or locking anything, and the next edit stores that under the feed lock.
    const linkedId = (
      await admin.execute<{ id: string }>(
        sql`select id from app.planned_sessions where completed_activity_id = ${activityId}`,
      )
    ).rows[0]!.id;
    expect(linkedId).toBe(detail.sessions[0]!.id);
    await admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`update app.activities set deleted_at = now() where id = ${activityId}`);
    });
    const stored = async () =>
      (
        await admin.execute<{ status: string; completed_activity_id: string | null }>(
          sql`select status, completed_activity_id from app.planned_sessions where id = ${linkedId}`,
        )
      ).rows[0];
    expect(await stored()).toEqual({ status: 'done', completed_activity_id: activityId });

    // A sync batch of the user holds the feed lock, and only that (not the orphaned session's row), so a waiting edit
    // can only be waiting for the feed lock (#597). Reads still answer at once.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const holder = admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: user.userId })}, true)`);
      await tx.execute(sql`select app.sync_begin()`);
      locked();
      await released;
    });
    await holding;
    let edited = false;
    const edit = send(user, 'patch', `/v1/planned-sessions/${linkedId}`, { title: 'Easy' }).then((res) => {
      edited = true;
      return res;
    });
    try {
      const calendar = await get(user, '/v1/planned-sessions').query({
        from: '2026-11-20',
        to: '2026-11-20',
        planId: detail.id,
      });
      expect(calendar.status).toBe(200);
      const shown = (
        calendar.body as { items: { id: string; status: string; completedActivityId: string | null }[] }
      ).items.find((s) => s.id === linkedId);
      expect(shown).toMatchObject({ status: 'planned', completedActivityId: null, completionSource: null });
      expect((await get(user, `/v1/planned-sessions/${linkedId}`)).body).toMatchObject({ status: 'planned' });
      expect((await get(user, `/v1/plans/${detail.id}`)).status).toBe(200);
      // The edit waits for the feed lock.
      expect(edited).toBe(false);
      expect(await stored()).toEqual({ status: 'done', completed_activity_id: activityId });
    } finally {
      release();
      await holder;
    }
    expect((await edit).status).toBe(200);
    expect(await stored()).toEqual({ status: 'planned', completed_activity_id: null });
  });
});
