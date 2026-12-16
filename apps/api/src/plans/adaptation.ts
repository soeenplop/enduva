// Weekly plan adaptation (task 4.5, ADR-0009 → Adaptation). `app.plan_adaptations` holds one adaptation per plan week
// and is its queue: the worker's weekly run (`queueDueAdaptations`) and the user's request (`requestAdaptation`) insert
// the `pending` row of a plan's current week, and `adaptPendingPlans` works it.
//
// The rules decide (packages/domain → plan/adaptation): from the past week's completed vs. planned sessions, its RPE and
// the training load (CTL/ATL/TSB on the user's load model; a low-confidence series is context only). When the week
// needs easing, the model rewrites the open sessions within the rules' bounds and explains why, through the egress gate
// (AI training/coach consent, quota); without it, or when its rewrite leaves the bounds, the rule-based adaptation is
// used. Only session targets change; each changed session's targets before and after are stored with the row.
import type {
  PlanAdaptation,
  PlanAdaptationChange,
  PlannedSession as ReadSession,
  SessionTargets,
} from '@enduva/contracts';
import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import {
  type AdaptableTargets,
  type AdaptationDecision,
  adaptationDecision,
  adaptSessions,
  withinAdaptationBounds,
} from '@enduva/domain';
import { type SQL, sql } from 'drizzle-orm';

import { isAccountActive, lockAccountStatus } from '../account-deletion/purge.js';
import { hasActiveConsent } from '../consent/consent.js';
import type { ModelRegistry } from '../ai/models.js';
import {
  type AdaptedPlanOutput,
  type AdaptationTargetsInput,
  planAdaptationPrompt,
  type PlanAdaptationInput,
} from '../ai/prompts/plan-adaptation.js';
import { withAiEgress } from '../ai/egress.js';
import { type AiEgress, runPrompt } from '../ai/run.js';
import { tryLockAiQuota, withinQuota } from '../ai/usage.js';
import { ProblemException } from '../problem/problem.js';
import { readSessions } from './read.js';

/** Plans queued per weekly run, and pending adaptations worked per run; the rest wait for the next. */
const QUEUE_PER_RUN = 200;
const JOBS_PER_RUN = 10;
/**
 * A scheduled adaptation waits this long after it was queued (within the hour after the user's local week boundary)
 * before it is worked: a session done late on the past week's last day that hasn't synced yet would otherwise count as
 * missed. Six hours: the week is evaluated in the early morning, before its first day's training, so that session can
 * still be eased. The user's own request is worked at once.
 */
export const ADAPTATION_GRACE_HOURS = 6;
/** The load series' confidence is judged over this many days before the week. */
const CONFIDENCE_WINDOW_DAYS = 42;
/** Planned time of a past training session without a duration. */
const DEFAULT_SESSION_S = 45 * 60;

/** A read session with its targets as written (the API validates them on every write), its workout typed. */
type Targets = Omit<SessionTargets, 'workout'> & { readonly workout: AdaptableTargets['workout'] };
type PlannedSession = Omit<ReadSession, 'targets'> & { readonly targets: Targets };

export interface AdaptationDeps {
  readonly db: Database;
  /** `undefined` when AI is not configured: the rule-based adaptation only. */
  readonly models: ModelRegistry | undefined;
  /** The daily AI quota; a user past it gets the rule-based adaptation. */
  readonly quota: number;
  readonly beforeRetry?: ((tx: Transaction) => Promise<boolean>) | undefined;
}

// Reads ---------------------------------------------------------------------------------------------------------------

const iso = (column: string) => sql.raw(`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

/** The user's adaptations matching `where` (over `a`), newest week first. */
export async function readAdaptations(tx: Transaction, where: SQL, limit = 1): Promise<PlanAdaptation[]> {
  const { rows } = await tx.execute<PlanAdaptation>(
    sql`select a.id, a.plan_id as "planId", a.week_start::text as "weekStart", a.status, a.trigger, a.reasons,
               a.volume_percent as "volumePercent", a.max_zone as "maxZone", a.summary, a.changes, a.prompt,
               a.model_id as model, ${iso('a.requested_at')} as "requestedAt",
               case when a.completed_at is null then null else ${iso('a.completed_at')} end as "completedAt"
        from app.plan_adaptations a
        where a.user_id = app.current_user_id() and ${where}
        order by a.week_start desc, a.requested_at desc limit ${limit}`,
  );
  return rows;
}

/**
 * Queues the adaptation of the plan's current week for the user (`POST /v1/plans/{id}/adaptations`) and returns it.
 * Idempotent per plan week; a `failed` one is queued again, and a pending `scheduled` one becomes `manual`, so it is
 * worked at once instead of after the grace period (its `requested_at` stays: nothing it was read for has changed).
 */
export async function requestAdaptation(tx: Transaction, planId: string): Promise<PlanAdaptation> {
  const { rows } = await tx.execute<{ status: string; week_start: string | null }>(
    sql`select t.status,
               case when d.today between t.start_date and t.end_date
                 then (t.start_date + 7 * ((d.today - t.start_date) / 7))::text end as week_start
        from app.training_plans t
        join app.profiles p on p.user_id = t.user_id
        cross join lateral (select (now() at time zone p.time_zone)::date as today) d
        where t.id = ${planId} and t.user_id = app.current_user_id() and t.status <> 'draft'`,
  );
  const plan = rows[0];
  if (plan === undefined) throw new ProblemException('not_found');
  if (plan.status !== 'active' || plan.week_start === null) throw new ProblemException('plan_not_active');
  await tx.execute(
    sql`insert into app.plan_adaptations as a (user_id, plan_id, week_start, trigger)
        values (app.current_user_id(), ${planId}, ${plan.week_start}::date, 'manual')
        on conflict (plan_id, week_start) do update
          set status = 'pending', trigger = 'manual',
              requested_at = case when a.status = 'failed' then now() else a.requested_at end
          where a.status = 'failed' or (a.status = 'pending' and a.trigger = 'scheduled')`,
  );
  return (await readAdaptations(tx, sql`a.plan_id = ${planId} and a.week_start = ${plan.week_start}::date`))[0]!;
}

// The worker --------------------------------------------------------------------------------------------------------

/** The weekly run: queues the current week of every active plan past its first week. Returns how many it queued. */
export async function queueDueAdaptations(db: Database, limit = QUEUE_PER_RUN): Promise<number> {
  return withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ queued: number }>(
      sql`select app.queue_due_plan_adaptations(${limit}) as queued`,
    );
    return rows[0]?.queued ?? 0;
  });
}

/**
 * Works the oldest pending adaptations that are due (`ADAPTATION_GRACE_HOURS`), one at a time. A failure marks its row
 * `failed` (the user can ask again), is reported and doesn't stop the others. Returns the number worked.
 */
export async function adaptPendingPlans(deps: AdaptationDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ id: string; user_id: string }>(
      sql`select id, user_id from app.plan_adaptations
          where status = 'pending'
            and (trigger = 'manual' or requested_at <= now() - make_interval(hours => ${ADAPTATION_GRACE_HOURS}))
          order by requested_at limit ${JOBS_PER_RUN}`,
    );
    return rows;
  });
  for (const row of pending) {
    try {
      await adaptPlanWeek(deps, row.user_id, row.id);
    } catch (error) {
      report(error);
    }
  }
  return pending.length;
}

type Job = {
  readonly plan_id: string;
  readonly week_start: string;
  readonly today: string;
  readonly locale: 'de' | 'en';
  readonly requested_at: string;
};

type Outcome = 'applied' | 'unchanged' | 'skipped' | 'gone';

/** What the job sees: the decision and the week's open sessions, both read in one transaction. */
type Evaluation = {
  readonly status: 'ready';
  readonly job: Job;
  readonly decision: AdaptationDecision;
  readonly sessions: readonly PlannedSession[];
};

/**
 * Works one pending adaptation. Returns what became of it; throws (after marking it `failed`) if it failed.
 *
 * In three steps, so no lock is held during the model call: the job reads the past week and the open sessions; the
 * model rewrites them through the egress gate in its own transaction (its usage commits there, whatever happens
 * next); and a short transaction locks the open sessions (`for update`), reads both again and writes. If anything
 * the job read has changed in between (a session edited, moved or completed, a late sync), the rewrite is dropped and
 * the rule-based adaptation of what is there now is written instead: deterministic, without a second call.
 */
export async function adaptPlanWeek(deps: AdaptationDeps, userId: string, id: string): Promise<Outcome> {
  try {
    const read = await withWorkerTx(deps.db, userId, async (tx) => {
      const evaluation = await evaluate(tx, id, false);
      if (evaluation.status !== 'ready') return evaluation;
      const { decision, sessions } = evaluation;
      if (decision.reasons.length === 0 || sessions.length === 0) {
        await complete(tx, id, { status: 'unchanged', decision });
        return { status: 'unchanged' } as const;
      }
      return { ...evaluation, form: deps.models === undefined ? null : await formOf(tx, evaluation.job, decision) };
    });
    if (read.status !== 'ready') return read.status;
    const suggested = adaptSessions(read.sessions, read.decision);
    const rewrite =
      deps.models === undefined
        ? undefined
        : await aiRewrite(deps, userId, read.job, read.decision, read.sessions, suggested, read.form);
    return await withWorkerTx(deps.db, userId, async (tx) => {
      const now = await evaluate(tx, id, true);
      if (now.status !== 'ready') return now.status;
      if (now.job.requested_at !== read.job.requested_at) return 'gone';
      const unchanged =
        JSON.stringify(now.decision) === JSON.stringify(read.decision) &&
        JSON.stringify(now.sessions) === JSON.stringify(read.sessions);
      return write(tx, id, now, unchanged ? rewrite : undefined);
    });
  } catch (error) {
    await withWorkerTx(deps.db, userId, (tx) =>
      tx.execute(
        sql`update app.plan_adaptations set status = 'failed', completed_at = clock_timestamp()
            where id = ${id} and status = 'pending'`,
      ),
    );
    throw error;
  }
}

/**
 * The pending job, the decision and the week's open training sessions (from today on), behind the gate: the account
 * active and the `health_data` consent given (a job without it is `skipped`). With `lock`, the job row and the week's
 * sessions are locked until the transaction ends, before they are read, so no edit slips in before the write.
 */
async function evaluate(
  tx: Transaction,
  id: string,
  lock: boolean,
): Promise<Evaluation | { readonly status: 'gone' | 'skipped' }> {
  // The egress gate's lock order: account, then consents (src/ai/egress.ts), then the job.
  await lockAccountStatus(tx, 'shared');
  const active = await isAccountActive(tx);
  const healthData = active && (await hasActiveConsent(tx, 'health_data'));
  const job = (
    await tx.execute<Job>(
      sql`select a.plan_id, a.week_start::text, (now() at time zone p.time_zone)::date::text as today, p.locale,
                 a.requested_at::text
          from app.plan_adaptations a join app.profiles p on p.user_id = a.user_id
          where a.id = ${id} and a.status = 'pending'
          for update of a ${lock ? sql`` : sql`skip locked`}`,
    )
  ).rows[0];
  if (job === undefined || !active) return { status: 'gone' };
  if (!healthData) {
    await complete(tx, id, { status: 'skipped' });
    return { status: 'skipped' };
  }
  const week = sql`s.plan_id = ${job.plan_id} and s.date >= greatest(${job.week_start}::date, ${job.today}::date)
    and s.date < ${job.week_start}::date + 7`;
  if (lock) await tx.execute(sql`select s.id from app.planned_sessions s where ${week} order by s.id for update`);
  const decision = adaptationDecision(await pastWeek(tx, job));
  const sessions = (await readSessions(
    tx,
    sql`${week} and s.kind <> 'rest' and s.status in ('planned', 'moved')
        and s.completed_activity_id is null and s.completed_workout_id is null`,
  )) as PlannedSession[];
  return { status: 'ready', job, decision, sessions };
}

async function complete(
  tx: Transaction,
  id: string,
  fields: {
    status: 'applied' | 'unchanged' | 'skipped';
    decision?: AdaptationDecision;
    changes?: readonly PlanAdaptationChange[];
    ai?: { summary: string; prompt: string; modelId: string; locale: string };
  },
): Promise<void> {
  const { decision, ai } = fields;
  await tx.execute(
    sql`update app.plan_adaptations
        set status = ${fields.status},
            reasons = array(select jsonb_array_elements_text(${JSON.stringify(decision?.reasons ?? [])}::jsonb)),
            volume_percent = ${decision === undefined ? null : Math.round(decision.volumeFactor * 100)},
            max_zone = ${decision?.maxZone ?? null}, changes = ${JSON.stringify(fields.changes ?? [])}::jsonb,
            summary = ${ai?.summary ?? null}, prompt = ${ai?.prompt ?? null}, model_id = ${ai?.modelId ?? null},
            locale = ${ai?.locale ?? null}, completed_at = clock_timestamp()
        where id = ${id}`,
  );
}

type Rewrite = { sessions: PlannedSession[]; summary: string; prompt: string; modelId: string };

/** Writes the eased sessions (the model's rewrite, if given, else the rule-based adaptation) and completes the job. */
async function write(
  tx: Transaction,
  id: string,
  { job, decision, sessions }: Evaluation,
  rewrite: Rewrite | undefined,
): Promise<'applied' | 'unchanged'> {
  if (decision.reasons.length === 0 || sessions.length === 0) {
    await complete(tx, id, { status: 'unchanged', decision });
    return 'unchanged';
  }
  const adapted = rewrite?.sessions ?? adaptSessions(sessions, decision);
  const ai =
    rewrite === undefined
      ? undefined
      : { summary: rewrite.summary, prompt: rewrite.prompt, modelId: rewrite.modelId, locale: job.locale };
  const changes: PlanAdaptationChange[] = [];
  for (const [i, before] of sessions.entries()) {
    const after = adapted[i]!;
    if (JSON.stringify(after.targets) === JSON.stringify(before.targets)) continue;
    await tx.execute(
      sql`update app.planned_sessions set targets = ${JSON.stringify(after.targets)}::jsonb where id = ${before.id}`,
    );
    changes.push({
      sessionId: before.id,
      date: before.date,
      title: before.title,
      before: before.targets,
      after: after.targets,
    });
  }
  await complete(tx, id, {
    status: changes.length === 0 ? 'unchanged' : 'applied',
    decision,
    changes,
    ...(ai === undefined ? {} : { ai }),
  });
  return changes.length === 0 ? 'unchanged' : 'applied';
}

/** Completed vs. planned time of the plan's past week, its RPE ratings and the load series with its confidence. */
async function pastWeek(tx: Transaction, job: Job) {
  const from = sql`${job.week_start}::date - 7`;
  const until = sql`${job.week_start}::date`;
  const { rows: planned } = await tx.execute<{ planned_s: number; completed_s: number }>(
    sql`select coalesce(sum(d.s), 0)::float8 as planned_s,
               coalesce(sum(d.s) filter (where s.status = 'done'), 0)::float8 as completed_s
        from app.planned_sessions s
        cross join lateral (select coalesce((s.targets->>'durationS')::float8, ${DEFAULT_SESSION_S}::float8) as s) d
        where s.plan_id = ${job.plan_id} and s.kind <> 'rest' and s.date >= ${from} and s.date < ${until}`,
  );
  const { rows: rpe } = await tx.execute<{ rpe: number }>(
    sql`select a.rpe from app.activities a
        where a.user_id = app.current_user_id() and a.deleted_at is null and a.rpe is not null
          and (a.started_at at time zone a.time_zone)::date >= ${from}
          and (a.started_at at time zone a.time_zone)::date < ${until}
        union all
        select w.rpe from app.workouts w join app.profiles p on p.user_id = w.user_id
        where w.user_id = app.current_user_id() and w.deleted_at is null and w.rpe is not null
          and (w.started_at at time zone p.time_zone)::date >= ${from}
          and (w.started_at at time zone p.time_zone)::date < ${until}`,
  );
  const { rows: load } = await tx.execute<{
    ctl: number;
    atl: number;
    tsb: number;
    estimated_share: number;
    unscored_share: number;
    load_model: 'trimp' | 'tss';
  }>(
    sql`with series as (
          select ctl, atl, tsb from app.daily_training_load
          where user_id = app.current_user_id() and date <= ${until} order by date desc limit 1
        ), loads as (
          select l.load_value, l.is_estimate from app.activity_load l
          join app.activities a on a.id = l.activity_id and a.deleted_at is null
          where l.user_id = app.current_user_id()
            and l.local_date >= ${until} - ${CONFIDENCE_WINDOW_DAYS}::int and l.local_date < ${until}
          union all
          select l.load_value, false from app.workout_load l
          join app.workouts w on w.id = l.workout_id and w.deleted_at is null
          where l.user_id = app.current_user_id()
            and l.local_date >= ${until} - ${CONFIDENCE_WINDOW_DAYS}::int and l.local_date < ${until}
        )
        select s.ctl, s.atl, s.tsb,
               coalesce((select sum(load_value) filter (where is_estimate) / nullif(sum(load_value), 0) from loads), 0)
                 ::float8 as estimated_share,
               coalesce((select count(*) filter (where load_value is null)::float8 / nullif(count(*), 0) from loads), 0)
                 ::float8 as unscored_share,
               (select load_model from app.profiles where user_id = app.current_user_id()) as load_model
        from series s`,
  );
  const series = load[0];
  return {
    plannedS: planned[0]?.planned_s ?? 0,
    completedS: planned[0]?.completed_s ?? 0,
    rpe: rpe.map((r) => r.rpe),
    load:
      series === undefined
        ? undefined
        : {
            ctl: series.ctl,
            atl: series.atl,
            tsb: series.tsb,
            estimatedShare: series.estimated_share,
            unscoredShare: series.unscored_share,
            model: series.load_model,
          },
  };
}

// The model ---------------------------------------------------------------------------------------------------------

const round1 = (value: number) => Math.round(value * 10) / 10;

const targetsInput = (t: PlannedSession['targets']): AdaptationTargetsInput => ({
  durationMin: t.durationS === null ? null : Math.round(t.durationS / 60),
  distanceKm: t.distanceM === null ? null : round1(t.distanceM / 1000),
  zone: t.zone,
});

/** The model's input: reasons, bounds, the past week in short, and the sessions with the rule-based suggestion. */
export function adaptationInput(
  decision: AdaptationDecision,
  sessions: readonly PlannedSession[],
  suggested: readonly PlannedSession[],
  form: number | null,
  weekStart: string,
): PlanAdaptationInput {
  return {
    reasons: decision.reasons,
    bounds: { maxVolumePercent: Math.round(decision.volumeFactor * 100), maxZone: decision.maxZone },
    pastWeek: {
      completionPercent: decision.completionShare === null ? null : Math.round(decision.completionShare * 100),
      averageRpe: decision.averageRpe,
      form,
      loadLowConfidence: decision.loadLowConfidence,
    },
    sessions: sessions.map((s, index) => ({
      index,
      day: (Date.parse(s.date) - Date.parse(weekStart)) / 86_400_000 + 1,
      kind: s.kind,
      sport: s.sport,
      title: s.title,
      planned: targetsInput(s.targets),
      suggested: targetsInput(suggested[index]!.targets),
    })),
  };
}

/**
 * The model's rewrite applied to the sessions, or `undefined` if it isn't a complete one: every session exactly once.
 * The structured workout keeps the rule-based easing (fewer repeats, capped zones).
 */
export function rewrittenSessions(
  output: AdaptedPlanOutput,
  sessions: readonly PlannedSession[],
  suggested: readonly PlannedSession[],
): PlannedSession[] | undefined {
  if (output.sessions.length !== sessions.length) return undefined;
  const byIndex = new Map(output.sessions.map((s) => [s.index, s]));
  if (byIndex.size !== sessions.length) return undefined;
  const result: PlannedSession[] = [];
  for (const [index, session] of sessions.entries()) {
    const out = byIndex.get(index);
    if (out === undefined) return undefined;
    const numbers = [out.durationMin, out.distanceKm].filter((n) => n !== null);
    if (numbers.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
    result.push({
      ...session,
      targets: {
        ...suggested[index]!.targets,
        durationS: out.durationMin === null ? null : Math.round(out.durationMin) * 60,
        distanceM: out.distanceKm === null ? null : Math.round(out.distanceKm * 1000),
        zone: out.zone,
      },
    });
  }
  return result;
}

/**
 * The model's rewrite, or `undefined` for the rule-based adaptation: without the AI consent or quota, on invalid
 * output (twice) or a provider failure. Runs in its own egress transaction (account, consents and the user's quota
 * checked and locked there), so the usage it records commits even if the write that follows fails.
 */
async function aiRewrite(
  deps: AdaptationDeps,
  userId: string,
  job: Job,
  decision: AdaptationDecision,
  sessions: readonly PlannedSession[],
  suggested: readonly PlannedSession[],
  form: number | null,
): Promise<Rewrite | undefined> {
  const valid = (output: AdaptedPlanOutput) => {
    const rewritten = rewrittenSessions(output, sessions, suggested);
    return (
      rewritten !== undefined &&
      output.summary.trim().length > 0 &&
      withinAdaptationBounds(sessions, rewritten, decision)
    );
  };
  const egress: AiEgress = (user, feature, run) =>
    withAiEgress(deps.db, user, feature, async (tx) =>
      (await tryLockAiQuota(tx)) && (await withinQuota(tx, deps.quota)) ? run(tx) : undefined,
    );
  let outcome;
  try {
    outcome = await runPrompt(
      { db: deps.db, models: deps.models, beforeRetry: deps.beforeRetry, egress },
      planAdaptationPrompt,
      {
        userId,
        locale: job.locale,
        input: adaptationInput(decision, sessions, suggested, form, job.week_start),
        accept: valid,
      },
    );
  } catch {
    // Invalid output twice, or the provider failed: the rule-based adaptation stands.
    return undefined;
  }
  if (outcome.status !== 'done' || !valid(outcome.output)) return undefined;
  return {
    sessions: rewrittenSessions(outcome.output, sessions, suggested)!,
    summary: outcome.output.summary.trim().slice(0, 2000),
    prompt: outcome.prompt,
    modelId: outcome.modelId,
  };
}

/** The form (TSB) the model may see: only from a trustworthy series. */
async function formOf(tx: Transaction, job: Job, decision: AdaptationDecision): Promise<number | null> {
  if (decision.loadLowConfidence) return null;
  const { rows } = await tx.execute<{ tsb: number }>(
    sql`select tsb from app.daily_training_load
        where user_id = app.current_user_id() and date <= ${job.week_start}::date order by date desc limit 1`,
  );
  return rows[0] === undefined ? null : round1(rows[0].tsb);
}
