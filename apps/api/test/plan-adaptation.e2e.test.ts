// Weekly plan adaptation (task 4.5) against the LOCAL Supabase stack, with the fixture scenarios of the acceptance check:
// a missed week eases the next one (rule-based, without the AI consent), a week at high RPE is rewritten by the model
// within the rules' bounds (a recorded replay) and explained, and fatigue on a low-confidence load series changes
// nothing. Also the endpoint (consent, inactive plans, idempotent per plan week, a failed one queued again), the
// worker's weekly queue and its grace period, owner-only reads, an edit during the model call (no lock held, the
// rule-based adaptation of the edited week is written) and a failed write (the call's usage stays recorded).
import { randomUUID } from 'node:crypto';

import {
  type ActivityData,
  type ConsentPurpose,
  consentVersions,
  type PlanCreate,
  PlanAdaptation,
  type PlannedSessionData,
  SyncPushResponse,
  TrainingPlanDetail,
} from '@enduva/contracts';
import { createDatabase, type Database } from '@enduva/db';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { planAdaptationPrompt } from '../src/ai/prompts/plan-adaptation.js';
import {
  ADAPTATION_GRACE_HOURS,
  adaptPendingPlans,
  adaptPlanWeek,
  queueDueAdaptations,
} from '../src/plans/adaptation.js';
import { activityData } from './activity-fixtures.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import {
  ADMIN_URL,
  API_URL,
  localAuth,
  newUser as createUser,
  removeTestUser,
  type Session,
  WORKER_URL,
} from './local-supabase.js';
import { createTestApp, http, testEnv } from './support.js';

const auth = localAuth();
if (auth === undefined)
  console.warn('[skipped] local Supabase is not running: plan adaptation e2e tests need `db:start` + `db:reset`');

const QUOTA = 5;
const DAY_MS = 86_400_000;
/** Today in the users' (default) time zone, and the day `offset` days from it. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
const day = (offset: number) => new Date(Date.parse(today()) + offset * DAY_MS).toISOString().slice(0, 10);

const targets = (durationMin: number, zone: number | null = null, distanceKm: number | null = null) => ({
  durationS: durationMin * 60,
  distanceM: distanceKm === null ? null : distanceKm * 1000,
  zone,
  workout: null,
});
const run = (offset: number, title: string, t: PlannedSessionData['targets']): PlannedSessionData => ({
  date: day(offset),
  sortOrder: 0,
  kind: 'endurance',
  sport: 'run',
  title,
  notes: null,
  targets: t,
  routineId: null,
});
const INTERVALS = {
  ...targets(60, 4, 10),
  workout: {
    warmup: {
      durationS: 900,
      distanceM: null,
      target: { metric: 'heart_rate_zone' as const, zone: 2, min: null, max: null },
    },
    blocks: [
      {
        iterations: 6,
        steps: [
          {
            purpose: 'work' as const,
            durationS: 180,
            distanceM: null,
            target: { metric: 'heart_rate_zone' as const, zone: 5, min: null, max: null },
          },
          { purpose: 'recovery' as const, durationS: 120, distanceM: null, target: null },
        ],
      },
    ],
    cooldown: null,
  },
};
/** A plan in its second week: last week's three runs, and this week's intervals, easy run and long run. */
const plan = (): PlanCreate => ({
  name: 'Base block',
  goal: null,
  focus: 'endurance',
  startDate: day(-7),
  endDate: day(20),
  sessions: [
    run(-6, 'Easy run', targets(60, 2)),
    run(-4, 'Tempo run', targets(60, 3)),
    run(-2, 'Long run', targets(60, 2)),
    run(1, 'Intervals', INTERVALS),
    run(3, 'Easy run', targets(45, 2, 8)),
    run(5, 'Long run', targets(100, 2, 18)),
  ],
});

describe.skipIf(auth === undefined)('plan adaptation (e2e, local Supabase)', () => {
  let app: NestExpressApplication;
  let admin: Database;
  let worker: Database;
  const users: string[] = [];

  beforeAll(async () => {
    if (auth === undefined) return;
    app = await createTestApp(testEnv({ DATABASE_URL: API_URL, AUTH_ISSUER: auth.issuer }));
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    await Promise.allSettled(users.map((userId) => removeTestUser(auth!, userId)));
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  const bearer = (user: Session) => `Bearer ${user.accessToken}`;
  async function newUser(...purposes: ConsentPurpose[]): Promise<Session> {
    const session = await createUser(auth!);
    users.push(session.userId);
    for (const purpose of purposes) {
      const res = await http(app)
        .put(`/v1/me/consents/${purpose}`)
        .set('authorization', bearer(session))
        .send({ granted: true, consentVersion: consentVersions[purpose], source: 'web' });
      expect(res.status).toBe(200);
    }
    return session;
  }
  async function createPlan(user: Session, body: PlanCreate = plan()): Promise<TrainingPlanDetail> {
    const res = await http(app).post('/v1/plans').set('authorization', bearer(user)).send(body);
    expect(res.status).toBe(201);
    return TrainingPlanDetail.parse(res.body);
  }
  const getPlan = async (user: Session, id: string) => {
    const res = await http(app).get(`/v1/plans/${id}`).set('authorization', bearer(user));
    expect(res.status).toBe(200);
    return TrainingPlanDetail.parse(res.body);
  };
  const adapt = (user: Session, id: string) =>
    http(app).post(`/v1/plans/${id}/adaptations`).set('authorization', bearer(user));
  const requested = async (user: Session, id: string) => {
    const res = await adapt(user, id);
    expect(res.status).toBe(202);
    return PlanAdaptation.parse(res.body);
  };
  async function pushActivity(user: Session, overrides: Partial<ActivityData>): Promise<void> {
    const mutation = {
      mutationId: randomUUID(),
      entity: 'activity',
      entityId: randomUUID(),
      op: 'upsert',
      payload: activityData(overrides),
    };
    const res = await http(app)
      .post('/v1/sync/push')
      .set('authorization', bearer(user))
      .send({ mutations: [mutation] });
    expect(res.status).toBe(200);
    expect(SyncPushResponse.parse(res.body).results[0]!.status).toBe('applied');
  }
  /** A one-hour run on day `offset` at noon, Berlin time, which completes that day's planned run. */
  const runOn = (user: Session, offset: number, rpe: number) =>
    pushActivity(user, {
      startedAt: `${day(offset)}T11:00:00.000Z`,
      timeZone: 'Europe/Berlin',
      durationS: 3600,
      movingTimeS: 3600,
      distanceM: 10_000,
      rpe,
    });
  const deps = (model?: Parameters<typeof fixtureModels>[0]) => ({
    db: worker,
    models: model === undefined ? undefined : fixtureModels(model),
    quota: QUOTA,
  });
  const usageCount = async (userId: string) => {
    const { rows } = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from app.ai_usage where user_id = ${userId} and feature = 'plan_adaptation'`,
    );
    return rows[0]!.n;
  };
  const durations = (detail: TrainingPlanDetail) =>
    detail.sessions.filter((s) => s.date > today()).map((s) => [s.title, s.targets.durationS, s.targets.zone]);

  it('eases back in after a missed week (rule-based without the AI consent), once per week', async () => {
    const user = await newUser('health_data');
    const created = await createPlan(user);
    const queued = await requested(user, created.id);
    expect(queued).toMatchObject({ status: 'pending', trigger: 'manual', weekStart: today(), reasons: [] });

    expect(await adaptPlanWeek(deps(), user.userId, queued.id)).toBe('applied');
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({
      id: queued.id,
      status: 'applied',
      reasons: ['missed_week'],
      volumePercent: 60,
      maxZone: 2,
      summary: null,
      prompt: null,
    });
    expect(durations(detail)).toEqual([
      ['Intervals', 36 * 60, 2],
      ['Easy run', 27 * 60, 2],
      ['Long run', 60 * 60, 2],
    ]);
    const intervals = detail.sessions.find((s) => s.title === 'Intervals')!;
    expect(intervals.targets.workout).toMatchObject({
      blocks: [{ iterations: 4, steps: [{ target: { zone: 2 } }, { target: null }] }],
    });
    expect(detail.adaptation!.changes.map((c) => [c.title, c.before.durationS, c.after.durationS])).toEqual([
      ['Intervals', 3600, 36 * 60],
      ['Easy run', 45 * 60, 27 * 60],
      ['Long run', 100 * 60, 60 * 60],
    ]);
    // Past sessions stay as they were.
    expect(detail.sessions.filter((s) => s.date < today()).every((s) => s.targets.durationS === 3600)).toBe(true);

    // Idempotent per plan week: the same adaptation, not worked again.
    expect((await requested(user, created.id)).id).toBe(queued.id);
    expect(await adaptPlanWeek(deps(), user.userId, queued.id)).toBe('gone');
    expect(durations(await getPlan(user, created.id))[0]).toEqual(['Intervals', 36 * 60, 2]);
  });

  it('lets the model rewrite a week at high RPE within the bounds and explain it', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const created = await createPlan(user);
    for (const offset of [-6, -4, -2]) await runOn(user, offset, 9);
    const before = await getPlan(user, created.id);
    expect(before.sessions.filter((s) => s.date < today()).map((s) => s.status)).toEqual(['done', 'done', 'done']);

    const queued = await requested(user, created.id);
    const recording = loadRecording('plan-adaptation-high-rpe-de', planAdaptationPrompt);
    expect(await adaptPlanWeek(deps(replay(recording)), user.userId, queued.id)).toBe('applied');
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({
      status: 'applied',
      reasons: ['high_rpe'],
      volumePercent: 85,
      maxZone: 3,
      prompt: 'plan-adaptation@2',
      model: 'fixture-model',
    });
    expect(detail.adaptation!.summary).toMatch(/hart/);
    // The model kept the long run and cut the intervals instead.
    expect(durations(detail)).toEqual([
      ['Intervals', 35 * 60, 3],
      ['Easy run', 40 * 60, 2],
      ['Long run', 100 * 60, 2],
    ]);
    expect(await usageCount(user.userId)).toBe(1);
  });

  it('falls back to the rule-based adaptation when the model leaves the bounds', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const created = await createPlan(user);
    for (const offset of [-6, -4, -2]) await runOn(user, offset, 9);
    const queued = await requested(user, created.id);
    const recording = loadRecording('plan-adaptation-high-rpe-de', planAdaptationPrompt);
    const tooLong = {
      ...recording,
      responses: [1, 2].map(() => ({
        text: JSON.stringify({
          summary: 'Keep going.',
          sessions: [0, 1, 2].map((index) => ({ index, durationMin: 100, distanceKm: null, zone: 2 })),
        }),
        inputTokens: 10,
        outputTokens: 10,
      })),
    };
    expect(await adaptPlanWeek(deps(replay(tooLong)), user.userId, queued.id)).toBe('applied');
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({ reasons: ['high_rpe'], summary: null, prompt: null });
    expect(durations(detail)).toEqual([
      ['Intervals', 51 * 60, 3],
      ['Easy run', 38 * 60, 2],
      ['Long run', 85 * 60, 2],
    ]);
  });

  it('writes the rule-based adaptation of the edited week when a session changes during the model call', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const created = await createPlan(user);
    for (const offset of [-6, -4, -2]) await runOn(user, offset, 9);
    const queued = await requested(user, created.id);
    const recording = loadRecording('plan-adaptation-high-rpe-de', planAdaptationPrompt);
    // The user shortens the easy run while the model answers; no session lock is held, so the edit doesn't wait.
    const edit = async () => {
      await admin.execute(
        sql`update app.planned_sessions set targets = jsonb_set(targets, '{durationS}', '1800'), updated_at = now()
            where plan_id = ${created.id} and date = ${day(3)}::date`,
      );
    };
    expect(await adaptPlanWeek(deps(replay(recording, edit)), user.userId, queued.id)).toBe('applied');
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({ reasons: ['high_rpe'], summary: null, prompt: null, model: null });
    expect(durations(detail)).toEqual([
      ['Intervals', 51 * 60, 3],
      ['Easy run', 26 * 60, 2],
      ['Long run', 85 * 60, 2],
    ]);
    // The call was made and stays accounted for.
    expect(await usageCount(user.userId)).toBe(1);
  });

  it('keeps the model call’s usage when the write after it fails', async () => {
    const user = await newUser('health_data', 'ai_coach');
    const created = await createPlan(user);
    for (const offset of [-6, -4, -2]) await runOn(user, offset, 9);
    const queued = await requested(user, created.id);
    const recording = loadRecording('plan-adaptation-high-rpe-de', planAdaptationPrompt);
    const name = `fail_adaptation_${randomUUID().replaceAll('-', '')}`;
    // While the model answers, every write to this plan's sessions starts to fail.
    const breakWrites = async () => {
      await admin.execute(
        sql.raw(`create function public.${name}() returns trigger language plpgsql as $$
                 begin raise exception 'write failed'; end $$`),
      );
      await admin.execute(
        sql.raw(`create trigger ${name} before update on app.planned_sessions for each row
                 when (old.plan_id = '${created.id}') execute function public.${name}()`),
      );
    };
    try {
      await expect(adaptPlanWeek(deps(replay(recording, breakWrites)), user.userId, queued.id)).rejects.toThrow();
    } finally {
      await admin.execute(sql.raw(`drop trigger if exists ${name} on app.planned_sessions`));
      await admin.execute(sql.raw(`drop function if exists public.${name}()`));
    }
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({ id: queued.id, status: 'failed' });
    expect(durations(detail)[0]).toEqual(['Intervals', 3600, 4]);
    expect(await usageCount(user.userId)).toBe(1);
  });

  it('only notes fatigue on a low-confidence load series, never acts on it', async () => {
    const user = await newUser('health_data');
    const created = await createPlan(user);
    for (const offset of [-6, -4, -2]) await runOn(user, offset, 5);
    // Very fatigued, but every load in the window is estimated (e.g. from age-based thresholds).
    await admin.execute(
      sql`insert into app.daily_training_load (user_id, date, load, ctl, atl, tsb)
          values (${user.userId}, ${day(-1)}::date, 150, 50, 90, -40)
          on conflict (user_id, date) do update set ctl = 50, atl = 90, tsb = -40`,
    );
    await admin.execute(
      sql`insert into app.activity_load (activity_id, user_id, load_value, method, intensity_factor, is_estimate,
                                         activity_version, local_date, thresholds_version)
          select id, user_id, 90, 'hrtss', 0.9, true, version, (started_at at time zone time_zone)::date, '{}'
          from app.activities where user_id = ${user.userId}
          on conflict (activity_id) do update
            set load_value = 90, method = 'hrtss', intensity_factor = 0.9, is_estimate = true,
                local_date = excluded.local_date`,
    );
    const queued = await requested(user, created.id);
    expect(await adaptPlanWeek(deps(), user.userId, queued.id)).toBe('unchanged');
    const detail = await getPlan(user, created.id);
    expect(detail.adaptation).toMatchObject({ status: 'unchanged', reasons: [], volumePercent: 100, changes: [] });
    expect(durations(detail)[0]).toEqual(['Intervals', 3600, 4]);

    // The same fatigue on a measured series eases the week (of a new plan, whose past week was missed too).
    await admin.execute(sql`update app.activity_load set is_estimate = false where user_id = ${user.userId}`);
    const next = await createPlan(user);
    const second = await requested(user, next.id);
    expect(await adaptPlanWeek(deps(), user.userId, second.id)).toBe('applied');
    expect((await getPlan(user, next.id)).adaptation).toMatchObject({
      reasons: ['missed_week', 'high_fatigue'],
      volumePercent: 60,
    });
  });

  it('is queued weekly by the worker for active plans past their first week', async () => {
    const user = await newUser('health_data');
    const due = await createPlan(user);
    const firstWeek = await createPlan(user, { ...plan(), startDate: day(-3), sessions: [] });
    const archived = await createPlan(user);
    await http(app).patch(`/v1/plans/${archived.id}`).set('authorization', bearer(user)).send({ status: 'archived' });
    const noConsent = await newUser();
    const other = await createPlan(noConsent);

    await queueDueAdaptations(worker);
    await queueDueAdaptations(worker);
    const { rows } = await admin.execute<{ plan_id: string; week_start: string; trigger: string }>(
      sql`select plan_id, week_start::text, trigger from app.plan_adaptations
          where plan_id in (${due.id}, ${firstWeek.id}, ${archived.id}, ${other.id})`,
    );
    expect(rows).toEqual([{ plan_id: due.id, week_start: today(), trigger: 'scheduled' }]);
    // The user's request finds the queued one.
    expect(await requested(user, due.id)).toMatchObject({ status: 'pending', trigger: 'manual' });
  });

  it('works a scheduled adaptation only after the grace period, a requested one at once', async () => {
    const user = await newUser('health_data');
    const scheduled = await createPlan(user);
    const manual = await createPlan(user);
    const { rows } = await admin.execute<{ id: string }>(
      sql`insert into app.plan_adaptations (user_id, plan_id, week_start, trigger)
          values (${user.userId}, ${scheduled.id}, ${today()}::date, 'scheduled') returning id`,
    );
    const queued = rows[0]!.id;
    const requestedNow = await requested(user, manual.id);
    const status = async (id: string) =>
      (await admin.execute<{ status: string }>(sql`select status from app.plan_adaptations where id = ${id}`)).rows[0]!
        .status;

    // The due adaptations, also any other user's still pending in the shared database (bounded: a row of an account
    // being deleted stays pending).
    const workDue = async () => {
      for (let run = 0; run < 5 && (await adaptPendingPlans(deps(), () => {})) > 0; run++);
    };

    // Just queued: the past week's last sessions may not have synced yet.
    await workDue();
    expect(await status(queued)).toBe('pending');
    expect(await status(requestedNow.id)).toBe('applied');

    // Past the grace period (queued long ago, so it is among the oldest pending): worked.
    await admin.execute(
      sql`update app.plan_adaptations
          set requested_at = now() - make_interval(hours => ${ADAPTATION_GRACE_HOURS} + 24 * 30)
          where id = ${queued}`,
    );
    await workDue();
    expect(await status(queued)).toBe('applied');
  });

  it('works a scheduled adaptation at once when the user asks for it within the grace period', async () => {
    const user = await newUser('health_data');
    const created = await createPlan(user);
    const { rows } = await admin.execute<{ id: string; requested_at: string }>(
      sql`insert into app.plan_adaptations (user_id, plan_id, week_start, trigger)
          values (${user.userId}, ${created.id}, ${today()}::date, 'scheduled') returning id, requested_at::text`,
    );
    const queued = rows[0]!;

    // Idempotent per plan week: the same row, now manual, its `requested_at` unchanged.
    const asked = await requested(user, created.id);
    expect(asked).toMatchObject({ id: queued.id, status: 'pending', trigger: 'manual' });
    const { rows: after } = await admin.execute<{ requested_at: string }>(
      sql`select requested_at::text from app.plan_adaptations where id = ${queued.id}`,
    );
    expect(after[0]!.requested_at).toBe(queued.requested_at);
    expect(await requested(user, created.id)).toMatchObject({ id: queued.id, status: 'pending', trigger: 'manual' });

    // The worker picks it up at once (also any other user's due rows in the shared database, bounded).
    const status = async () =>
      (await admin.execute<{ status: string }>(sql`select status from app.plan_adaptations where id = ${queued.id}`))
        .rows[0]!.status;
    for (let run = 0; run < 5 && (await status()) === 'pending'; run++) await adaptPendingPlans(deps(), () => {});
    expect(await status()).toBe('applied');
  });

  it('checks consent, plan and owner, and queues a failed adaptation again', async () => {
    const user = await newUser('health_data');
    const created = await createPlan(user);
    const stranger = await newUser('health_data');
    expect((await adapt(stranger, created.id)).status).toBe(404);
    expect((await adapt(user, 'not-a-uuid')).status).toBe(400);
    const noConsent = await newUser();
    const theirs = await createPlan(noConsent);
    expect((await adapt(noConsent, theirs.id)).status).toBe(403);
    const future = await createPlan(user, { ...plan(), startDate: day(3), sessions: [] });
    expect((await adapt(user, future.id)).body).toMatchObject({ code: 'plan_not_active' });

    const queued = await requested(user, created.id);
    await admin.execute(sql`update app.plan_adaptations set status = 'failed' where id = ${queued.id}`);
    expect(await requested(user, created.id)).toMatchObject({ id: queued.id, status: 'pending' });
    // Without the consent the plan reads without its adaptation, and the worker skips it.
    await http(app)
      .put('/v1/me/consents/health_data')
      .set('authorization', bearer(user))
      .send({ granted: false, source: 'web' });
    expect((await getPlan(user, created.id)).adaptation).toBeUndefined();
    expect(await adaptPlanWeek(deps(), user.userId, queued.id)).toBe('skipped');
  });
});
