// The coach's plan and activity writes (#86 phase 3, ADR-0011) against the LOCAL Supabase stack, with a scripted model:
// plans, planned sessions and activities are created, changed and deleted with a card, without the nutrition consent;
// an undo restores every row or none; completion and load follow; notes and measurements are kept and never sent;
// another account's rows are out of reach.
import {
  type Activity,
  type CoachCard,
  CoachReply,
  consentVersions,
  type PlannedSession,
  SyncPushResponse,
  type TrainingPlanDetail,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { addDays } from '../src/ai/coach/results.js';
import { fixtureModels } from './ai-fixtures.js';
import { type CoachStep, scriptedCoachModel } from './coach-model.js';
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
  console.warn('[skipped] local Supabase is not running: coach endurance e2e tests need `db:start` + `db:reset`');

const SECRET = 'geheime Notiz';
const coach = scriptedCoachModel();

describe.skipIf(auth === undefined)('coach plan and activity writes (e2e, local Supabase)', () => {
  /** Instances to send messages through in turn, so the per-IP throttle (10 a minute) doesn't decide. */
  let senders: NestExpressApplication[] = [];
  let app: NestExpressApplication;
  let sent = 0;
  let admin: Database;
  const users: string[] = [];
  let today: string;
  let yesterday: string;

  beforeAll(async () => {
    if (auth === undefined) return;
    const env = testEnv({
      DATABASE_URL: API_URL,
      AUTH_ISSUER: auth.issuer,
      AI_DAILY_QUOTA: '100',
    });
    senders = await Promise.all([1, 2, 3, 4, 5].map(() => createTestApp(env, { models: fixtureModels(coach.model) })));
    app = senders[0]!;
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    const { rows } = await admin.execute<{ today: string }>(
      sql`select (now() at time zone 'Europe/Berlin')::date::text as today`,
    );
    today = rows[0]!.today;
    yesterday = addDays(today, -1);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(senders.map((s) => s.close()));
    await admin?.$client.end();
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
  });

  beforeEach(() => {
    coach.script = [];
    coach.seen.length = 0;
  });

  const as = (user: Session) => ({ authorization: `Bearer ${user.accessToken}` });
  /** Training consents only: these tools must not need `ai_nutrition`. */
  async function newUser(): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of ['health_data', 'ai_coach'] as const) {
      const body = { granted: true, consentVersion: consentVersions[purpose], source: 'web' };
      expect((await http(app).put(`/v1/me/consents/${purpose}`).set(as(session)).send(body)).status).toBe(200);
    }
    return session;
  }
  /** One tool call: its card, and what the model got back. */
  async function call(user: Session, tool: string, input: object) {
    coach.script = [{ tool, input: () => input }, { text: 'Erledigt.' }] satisfies CoachStep[];
    const res = await http(senders[sent++ % senders.length]!)
      .post('/v1/ai/coach/messages')
      .set(as(user))
      .send({ text: 'Mach das.' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { cards } = CoachReply.parse(res.body).reply;
    return { card: cards[0]!, cards, result: (coach.seen.at(-1)!.results.at(-1) as { value: any }).value };
  }
  const undo = (user: Session, card: CoachCard) => http(app).post(`/v1/ai/coach/changes/${card.id}/undo`).set(as(user));
  const undone = async (user: Session, card: CoachCard) => {
    const res = await undo(user, card);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const conflicts = async (user: Session, card: CoachCard) =>
    expect((await undo(user, card)).body).toMatchObject({ code: 'coach_change_conflict' });
  const get = async <T>(user: Session, path: string): Promise<T> => {
    const res = await http(app).get(path).set(as(user));
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body as T;
  };
  const status = async (user: Session, path: string) => (await http(app).get(path).set(as(user))).status;
  const plan = (user: Session, id: string) => get<TrainingPlanDetail>(user, `/v1/plans/${id}`);
  const session = (user: Session, id: string) => get<PlannedSession>(user, `/v1/planned-sessions/${id}`);
  const activity = (user: Session, id: string) => get<Activity>(user, `/v1/activities/${id}`);
  const patchSession = async (user: Session, id: string, body: object) =>
    expect((await http(app).patch(`/v1/planned-sessions/${id}`).set(as(user)).send(body)).status).toBe(200);
  /** Without the times and version the database sets. */
  const META = ['createdAt', 'updatedAt', 'version'];
  const content = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value, (key, v) => (META.includes(key) ? undefined : v))) as T;

  /** A plan the user made, with notes: a run, strength and a rest day from `from` on. */
  async function newPlan(user: Session, from = today): Promise<TrainingPlanDetail> {
    const res = await http(app)
      .post('/v1/plans')
      .set(as(user))
      .send({
        name: 'Herbstplan',
        goal: '10 km',
        focus: 'hybrid',
        startDate: from,
        endDate: addDays(from, 13),
        sessions: [
          {
            date: from,
            kind: 'endurance',
            sport: 'run',
            title: 'Langer Lauf',
            notes: SECRET,
            targets: { durationS: 5400, zone: 2 },
          },
          { date: addDays(from, 1), kind: 'strength', title: 'Oberkörper' },
          { date: addDays(from, 2), kind: 'rest' },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as TrainingPlanDetail;
  }
  /** An activity from a watch. */
  async function pushRun(user: Session, fields: object = {}): Promise<string> {
    const id = randomUUID();
    const payload = {
      sport: 'run',
      startedAt: `${yesterday}T10:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      durationS: 2700,
      movingTimeS: 2650,
      distanceM: 8000,
      avgHeartRate: 150,
      title: 'Lauf',
      privateNotes: SECRET,
      description: SECRET,
      source: 'healthkit',
      externalId: randomUUID(),
      device: 'Apple Watch',
      laps: [{ index: 0, kind: 'auto_km', startOffsetS: 0, durationS: 330, distanceM: 1000 }],
      ...fields,
    };
    const res = await http(app)
      .post('/v1/sync/push')
      .set(as(user))
      .send({
        mutations: [{ mutationId: randomUUID(), entity: 'activity', entityId: id, op: 'upsert', payload }],
      });
    expect(SyncPushResponse.parse(res.body).results.map((r) => r.status)).toEqual(['applied']);
    return id;
  }
  const load = async (id: string) =>
    (
      await admin.execute<{ load: number | null; date: string }>(
        sql`select load_value::float8 as load, local_date::text as date from app.activity_load where activity_id = ${id}`,
      )
    ).rows[0];
  const recomputeFrom = async (user: Session) =>
    (
      await admin.execute<{ day: string }>(
        sql`select from_date::text as day from app.training_load_recompute where user_id = ${user.userId}`,
      )
    ).rows[0]?.day;

  it('moves, skips, adds and removes sessions in one change, and undoes all of it', async () => {
    const user = await newUser();
    const before = await newPlan(user);
    const [run, strength, rest] = before.sessions as [PlannedSession, PlannedSession, PlannedSession];
    const { card, result } = await call(user, 'change_planned_sessions', {
      update: [
        // Onto the rest day, which then is none anymore.
        { id: run.id, date: rest.date, durationMin: 75 },
        { id: strength.id, status: 'skipped' },
      ],
      add: [{ date: addDays(today, 5), kind: 'endurance', sport: 'ride', title: 'Locker rollen', distanceKm: 30 }],
    });
    expect(card).toMatchObject({
      kind: 'sessions',
      action: 'updated',
      sessions: {
        planId: before.id,
        planName: 'Herbstplan',
        sessions: [
          { sessionId: strength.id, status: 'skipped', change: 'changed', movedFrom: null },
          { date: rest.date, movedFrom: today, status: 'moved', durationS: 4500, zone: 2, change: 'changed' },
          { sessionId: rest.id, kind: 'rest', change: 'removed' },
          { sport: 'ride', distanceM: 30_000, status: 'planned', change: 'added' },
        ],
      },
    });
    expect(result).toMatchObject({ action: 'updated', planId: before.id });
    expect(await session(user, run.id)).toMatchObject({ originalDate: today, notes: SECRET, status: 'moved' });
    expect(JSON.stringify(coach.seen)).not.toContain(SECRET);

    await undone(user, card);
    expect(content(await plan(user, before.id))).toEqual(content(before));
    // Undoing again changes nothing.
    await undone(user, card);
  });

  it('undoes changes of a session in reverse order, and refuses after an edit by the user', async () => {
    const user = await newUser();
    const { id: planId, sessions } = await newPlan(user);
    const [run, strength] = sessions as [PlannedSession, PlannedSession];
    const first = await call(user, 'change_planned_sessions', { update: [{ id: run.id, title: 'Tempolauf' }] });
    const second = await call(user, 'change_planned_sessions', {
      update: [{ id: run.id, kind: 'rest', title: null }],
      remove: [strength.id],
    });
    expect(await session(user, run.id)).toMatchObject({ kind: 'rest', sport: null, targets: { durationS: null } });
    await conflicts(user, first.card);
    await undone(user, second.card);
    expect(await session(user, run.id)).toMatchObject({ kind: 'endurance', title: 'Tempolauf', notes: SECRET });
    await undone(user, first.card);
    expect(content((await plan(user, planId)).sessions)).toEqual(content(sessions));

    const third = await call(user, 'change_planned_sessions', {
      update: [{ id: run.id, status: 'skipped' }],
      remove: [strength.id],
    });
    await patchSession(user, run.id, { status: 'planned' });
    await conflicts(user, third.card);
    // All or nothing: the removed one stays removed.
    expect(await status(user, `/v1/planned-sessions/${strength.id}`)).toBe(404);
  });

  it('creates a plan from weeks, follows the generation rules, and deletes it again on undo', async () => {
    const user = await newUser();
    const monday = addDays(today, (8 - new Date(today).getUTCDay()) % 7 || 7);
    const week = (long: number) => [
      { day: 'tue', kind: 'endurance', sport: 'run', title: 'Locker', durationMin: 40, zone: 2 },
      { day: 'tue', kind: 'strength', title: 'Rumpf', durationMin: 20 },
      { day: 'sun', kind: 'endurance', sport: 'run', title: 'Lang', durationMin: long, distanceKm: 12, notes: 'Ruhig' },
    ];
    const plan0 = { name: '10 km', goal: 'Unter 50 min', focus: 'endurance', startDate: monday };
    const jump = await call(user, 'create_training_plan', {
      ...plan0,
      weeks: [{ sessions: week(60) }, { sessions: week(180) }],
    });
    expect(jump.cards).toEqual([]);
    expect(jump.result.error).toMatch(/week 2 has more than 10 %/);

    const { card, result } = await call(user, 'create_training_plan', {
      ...plan0,
      weeks: [{ repeat: 3, sessions: week(60) }, { sessions: week(75) }, { sessions: week(45) }],
    });
    expect(card).toMatchObject({
      kind: 'plan',
      action: 'created',
      plan: { name: '10 km', status: 'active', startDate: monday, endDate: addDays(monday, 34), sessionCount: 15 },
    });
    expect(card.plan!.sessions).toEqual([]);
    expect(card.plan!.weeks).toHaveLength(5);
    expect(card.plan!.weeks[3]).toEqual({ startDate: addDays(monday, 21), sessions: 3, durationS: 8100 });
    expect(result).toMatchObject({ planId: card.plan!.planId, sessionCount: 15 });
    const created = await plan(user, card.plan!.planId);
    expect(created).toMatchObject({ source: 'ai', aiPrompt: 'coach-chat@6', aiModel: 'fixture-model' });
    expect(created.sessions).toHaveLength(15 + 5 * 5);
    expect(created.sessions.filter((s) => s.date === addDays(monday, 1))).toMatchObject([
      { kind: 'endurance', sortOrder: 0 },
      { kind: 'strength', sortOrder: 1 },
    ]);

    // Another session in it: the undo would take it along.
    const added = await call(user, 'change_planned_sessions', {
      add: [{ date: monday, kind: 'endurance', sport: 'hike' }],
    });
    expect(added.card).toMatchObject({ action: 'updated' });
    await conflicts(user, card);
    await undone(user, added.card);
    await undone(user, card);
    expect(await status(user, `/v1/plans/${created.id}`)).toBe(404);
  });

  it('archives, renames and deletes a plan, and brings it back with its sessions and links', async () => {
    const user = await newUser();
    const { id } = await newPlan(user, yesterday);
    const runId = await pushRun(user);
    const before = await plan(user, id);
    expect(before.sessions[0]).toMatchObject({ status: 'done', completedActivityId: runId });

    const renamed = await call(user, 'update_training_plan', { id, name: 'Winterplan', status: 'archived' });
    expect(renamed.card).toMatchObject({
      kind: 'plan',
      action: 'updated',
      plan: { name: 'Winterplan', status: 'archived', sessions: [{ title: 'Langer Lauf' }, {}] },
    });
    const removed = await call(user, 'delete_training_plan', { id });
    expect(removed.card).toMatchObject({ action: 'deleted', plan: { planId: id, sessionCount: 2 } });
    expect(await status(user, `/v1/plans/${id}`)).toBe(404);
    expect(await status(user, `/v1/activities/${runId}`)).toBe(200);
    await conflicts(user, renamed.card);
    await undone(user, removed.card);
    await undone(user, renamed.card);
    expect(content(await plan(user, id))).toEqual(content(before));
  });

  it('refuses to restore a session whose plan or activity went elsewhere', async () => {
    const user = await newUser();
    const { id, sessions } = await newPlan(user, yesterday);
    const runId = await pushRun(user);
    const removed = await call(user, 'change_planned_sessions', { remove: [sessions[0]!.id] });
    const add = await call(user, 'change_planned_sessions', {
      planId: id,
      add: [{ date: yesterday, kind: 'endurance', sport: 'run' }],
    });
    const added = add.card.sessions!.sessions[0]!.sessionId;
    const linked = await call(user, 'change_planned_sessions', { update: [{ id: added, completedBy: runId }] });
    expect(linked.card.sessions!.sessions).toMatchObject([{ status: 'done' }]);
    expect(await session(user, added)).toMatchObject({ completedActivityId: runId, completionSource: 'manual' });
    await conflicts(user, removed.card);
    await undone(user, linked.card);
    expect(await session(user, added)).toMatchObject({ status: 'planned', completedActivityId: null });
    await undone(user, add.card);
    await undone(user, removed.card);
    expect(await session(user, sessions[0]!.id)).toMatchObject({ completedActivityId: runId, notes: SECRET });

    const again = await call(user, 'change_planned_sessions', { remove: [sessions[1]!.id] });
    expect((await http(app).delete(`/v1/plans/${id}`).set(as(user))).status).toBe(204);
    await conflicts(user, again.card);
  });

  it('moves the link of an activity between sessions, and back', async () => {
    const user = await newUser();
    const { id, sessions } = await newPlan(user, yesterday);
    const runId = await pushRun(user);
    const add = await call(user, 'change_planned_sessions', {
      planId: id,
      add: [{ date: today, kind: 'endurance', sport: 'run', title: 'Heute' }],
    });
    const target = add.card.sessions!.sessions[0]!.sessionId;
    const { card } = await call(user, 'change_planned_sessions', { update: [{ id: target, completedBy: runId }] });
    expect(card.sessions!.sessions).toMatchObject([
      { sessionId: sessions[0]!.id, status: 'planned' },
      { sessionId: target, status: 'done' },
    ]);
    await undone(user, card);
    expect(await session(user, sessions[0]!.id)).toMatchObject({
      completedActivityId: runId,
      completionSource: 'auto',
    });
    expect(await session(user, target)).toMatchObject({ status: 'planned', completedActivityId: null });
  });

  it('tells the model what is wrong with a session change', async () => {
    const user = await newUser();
    const none = await call(user, 'change_planned_sessions', { add: [{ date: today, kind: 'rest' }] });
    expect(none.result.error).toMatch(/no active plan/);
    const { sessions } = await newPlan(user, yesterday);
    await pushRun(user);
    const [run, strength] = sessions as [PlannedSession, PlannedSession];
    for (const [input, error] of [
      [{ update: [{ id: run.id, date: today }] }, /planned_session_completed/],
      [{ update: [{ id: strength.id, kind: 'endurance' }] }, /needs a sport/],
      [{ add: [{ date: today, kind: 'endurance' }] }, /sport/],
      [{ add: [{ date: today, kind: 'strength', routineId: randomUUID() }] }, /No such routine/],
      [{ update: [{ id: strength.id, title: 'Oberkörper' }] }, /Nothing to change/],
      [{}, /Nothing to change/],
    ] as const) {
      const { cards, result } = await call(user, 'change_planned_sessions', input);
      expect(result.error).toMatch(error);
      expect(cards).toEqual([]);
    }
  });

  it('logs a described activity with its load and plan session, corrects it, and undoes both', async () => {
    const user = await newUser();
    const { sessions } = await newPlan(user, yesterday);
    const run = sessions[0]!;
    const { card, result } = await call(user, 'log_activity', {
      title: 'Lockerer Lauf',
      sport: 'run',
      date: yesterday,
      durationMin: 45,
      distanceKm: 8,
      rpe: 4,
    });
    expect(card).toMatchObject({
      kind: 'activity',
      action: 'created',
      activity: { title: 'Lockerer Lauf', date: yesterday, sport: 'run', durationS: 2700, distanceM: 8000, rpe: 4 },
    });
    expect(card.activity!.speedMps).toBeCloseTo(8000 / 2700, 5);
    // 8 km in 45 min: the model gets the pace, never m/s (#665).
    expect(result).toMatchObject({ pace: '5:38 min/km' });
    expect(result).not.toHaveProperty('speedMps');
    expect(result.assumed).toEqual(['startTime']);
    const id = card.activity!.activityId;
    expect(await activity(user, id)).toMatchObject({ source: 'manual', movingTimeS: null, laps: [] });
    expect(await load(id)).toMatchObject({ load: expect.any(Number), date: yesterday });
    expect(await session(user, run.id)).toMatchObject({ status: 'done', completedActivityId: id });

    // It was a ride, two days ago and longer: it leaves the planned run, and the load follows.
    const first = (await load(id))!;
    const changed = await call(user, 'update_activity', {
      id,
      sport: 'ride',
      date: addDays(yesterday, -1),
      startTime: '07:30',
      durationMin: 90,
    });
    expect(changed.card.activity).toMatchObject({ date: addDays(yesterday, -1), durationS: 5400, distanceM: 8000 });
    expect(changed.result).toMatchObject({ speedKmh: 5.3 });
    expect((await load(id))!.date).toBe(addDays(yesterday, -1));
    expect((await load(id))!.load).not.toBe(first.load);
    expect(await session(user, run.id)).toMatchObject({ status: 'planned', completedActivityId: null });
    expect(await recomputeFrom(user)).toBe(addDays(yesterday, -1));

    await conflicts(user, card);
    await undone(user, changed.card);
    expect(await load(id)).toEqual(first);
    expect(await session(user, run.id)).toMatchObject({ status: 'done', completedActivityId: id });
    await undone(user, card);
    expect(await status(user, `/v1/activities/${id}`)).toBe(404);
    expect(await session(user, run.id)).toMatchObject({ status: 'planned', completedActivityId: null });
  });

  it('refuses to undo a logged activity whose plan session the user changed since', async () => {
    const user = await newUser();
    const { id: planId, sessions } = await newPlan(user, yesterday);
    const { card } = await call(user, 'log_activity', {
      title: 'Lauf',
      sport: 'run',
      date: yesterday,
      durationMin: 45,
    });
    const id = card.activity!.activityId;
    const link = async (sessionId: string) =>
      expect(
        (
          await http(app)
            .put(`/v1/planned-sessions/${sessionId}/completion`)
            .set(as(user))
            .send({ activityId: id, workoutId: null })
        ).status,
      ).toBeLessThan(300);
    // Confirmed by hand, then moved to another session.
    await link(sessions[0]!.id);
    await conflicts(user, card);
    const add = await call(user, 'change_planned_sessions', {
      planId,
      add: [{ date: today, kind: 'endurance', sport: 'run' }],
    });
    const other = add.card.sessions!.sessions.find((s) => s.change === 'added')!.sessionId;
    await link(other);
    await conflicts(user, card);
    expect(await session(user, other)).toMatchObject({ completedActivityId: id, completionSource: 'manual' });
  });

  it('refuses to undo a logged activity that matched no session and was linked by hand later (#633)', async () => {
    const user = await newUser();
    // No plan yet: the activity completes nothing, and the change records that (`completes: null`).
    const { card } = await call(user, 'log_activity', {
      title: 'Lauf',
      sport: 'run',
      date: yesterday,
      durationMin: 45,
    });
    const id = card.activity!.activityId;
    const { sessions } = await newPlan(user, yesterday);
    expect(await session(user, sessions[0]!.id)).toMatchObject({ completedActivityId: null });
    const linked = await http(app)
      .put(`/v1/planned-sessions/${sessions[0]!.id}/completion`)
      .set(as(user))
      .send({ activityId: id, workoutId: null });
    expect(linked.status).toBeLessThan(300);
    await conflicts(user, card);
    expect(await status(user, `/v1/activities/${id}`)).toBe(200);
    expect(await session(user, sessions[0]!.id)).toMatchObject({ completedActivityId: id, completionSource: 'manual' });
  });

  it('refuses to restore a plan whose recording was deleted since', async () => {
    const user = await newUser();
    const { id } = await newPlan(user, yesterday);
    const runId = await pushRun(user);
    const { card } = await call(user, 'delete_training_plan', { id });
    expect((await http(app).delete(`/v1/activities/${runId}`).set(as(user))).status).toBeLessThan(300);
    await conflicts(user, card);
    expect(await status(user, `/v1/plans/${id}`)).toBe(404);
  });

  it('keeps a rest day the user wrote on when its day gets training', async () => {
    const user = await newUser();
    const { id: planId, sessions } = await newPlan(user);
    const rest = sessions[2]!;
    await patchSession(user, rest.id, { notes: SECRET });
    const { card } = await call(user, 'change_planned_sessions', {
      planId,
      add: [{ date: rest.date, kind: 'endurance', sport: 'run' }],
    });
    expect(card.sessions!.sessions).toMatchObject([{ change: 'added' }]);
    expect(await session(user, rest.id)).toMatchObject({ kind: 'rest', notes: SECRET });
  });

  it('changes only title, sport and RPE of a recorded activity, and keeps the rest', async () => {
    const user = await newUser();
    const id = await pushRun(user);
    const before = await activity(user, id);
    const refused = await call(user, 'update_activity', { id, distanceKm: 10 });
    expect(refused.result.error).toMatch(/only its title, sport and RPE/);
    const { card } = await call(user, 'update_activity', { id, title: 'Waldlauf', sport: 'hike', rpe: 3 });
    const after = await activity(user, id);
    expect(content(after)).toEqual({
      ...content(before),
      title: 'Waldlauf',
      sport: 'hike',
      rpe: 3,
      trainingLoad: {
        model: 'trimp',
        value: expect.any(Number),
        method: 'srpe_if',
        intensityFactor: 0.6875,
        isEstimate: false,
        thresholds: [],
      },
    });
    expect(after.trainingLoad?.value).toBeGreaterThan(0);
    expect(JSON.stringify(coach.seen)).not.toContain(SECRET);
    await undone(user, card);
    expect(content(await activity(user, id))).toEqual(content(before));
  });

  it('deletes an activity and brings it back with its laps, load and plan session', async () => {
    const user = await newUser();
    const { sessions } = await newPlan(user, yesterday);
    const id = await pushRun(user);
    const before = await activity(user, id);
    const { card } = await call(user, 'delete_activity', { id });
    expect(card).toMatchObject({ action: 'deleted', activity: { activityId: id, title: 'Lauf' } });
    expect(await status(user, `/v1/activities/${id}`)).toBe(404);
    expect(await session(user, sessions[0]!.id)).toMatchObject({ status: 'planned', completedActivityId: null });
    await undone(user, card);
    expect(content(await activity(user, id))).toEqual(content(before));
    expect(await session(user, sessions[0]!.id)).toMatchObject({ status: 'done', completedActivityId: id });
    expect(await load(id)).toMatchObject({ date: yesterday });
  });

  it('never reaches another account’s plans, sessions or activities', async () => {
    const owner = await newUser();
    const other = await newUser();
    const { id: planId, sessions } = await newPlan(owner, yesterday);
    const activityId = await pushRun(owner);
    const own = await newPlan(other);
    const before = await plan(owner, planId);
    for (const [tool, input] of [
      ['update_training_plan', { id: planId, name: 'X' }],
      ['delete_training_plan', { id: planId }],
      ['change_planned_sessions', { remove: [sessions[0]!.id] }],
      ['change_planned_sessions', { update: [{ id: sessions[1]!.id, status: 'skipped' }] }],
      ['change_planned_sessions', { planId, add: [{ date: today, kind: 'rest' }] }],
      ['change_planned_sessions', { update: [{ id: own.sessions[0]!.id, completedBy: activityId }] }],
      ['update_activity', { id: activityId, title: 'X' }],
      ['delete_activity', { id: activityId }],
    ] as const) {
      const { cards, result } = await call(other, tool, input);
      expect(result.error, tool).toMatch(/No such|not_found/);
      expect(cards).toEqual([]);
    }
    const { card } = await call(owner, 'change_planned_sessions', { remove: [sessions[1]!.id] });
    expect((await undo(other, card)).status).toBe(404);
    await undone(owner, card);
    expect(content(await plan(owner, planId))).toEqual(content(before));
    expect(await status(owner, `/v1/activities/${activityId}`)).toBe(200);
  });
});
