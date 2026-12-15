// Weekly plan adaptation (task 4.5, ADR-0009 → Adaptation). `app.plan_adaptations` holds one adaptation per plan week
// and is its queue: the worker's weekly run (`queueDueAdaptations`) and the user's request (`requestAdaptation`) insert
// the `pending` row of a plan's current week, and `adaptPendingPlans` works it.
//
// The rules decide (packages/domain → plan/adaptation): from the past week's completed vs. planned sessions, its RPE and
// the training load (CTL/ATL/TSB on the TSS-equivalent scale; a low-confidence series is context only). When the week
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
import { AI_FEATURES } from '../ai/features.js';
import type { ModelRegistry } from '../ai/models.js';
import {
  type AdaptedPlanOutput,
  type AdaptationTargetsInput,
  planAdaptationPrompt,
  type PlanAdaptationInput,
} from '../ai/prompts/plan-adaptation.js';
import { runPrompt } from '../ai/run.js';
import { withinQuota } from '../ai/usage.js';
import { ProblemException } from '../problem/problem.js';
import { readSessions } from './read.js';

/** Plans queued per weekly run, and pending adaptations worked per run; the rest wait for the next. */
const QUEUE_PER_RUN = 200;
const JOBS_PER_RUN = 10;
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
 * Idempotent per plan week; a `failed` one is queued again.
 */
export async function requestAdaptation(tx: Transaction, planId: string): Promise<PlanAdaptation> {
  const { rows } = await tx.execute<{ status: string; week_start: string | null }>(
    sql`select t.status,
               case when d.today between t.start_date and t.end_date
                 then (t.start_date + 7 * ((d.today - t.start_date) / 7))::text end as week_start
        from app.training_plans t
        join app.profiles p on p.user_id = t.user_id
        cross join lateral (select (now() at time zone p.time_zone)::date as today) d
        where t.id = ${planId} and t.user_id = app.current_user_id()`,
  );
  const plan = rows[0];
  if (plan === undefined) throw new ProblemException('not_found');
  if (plan.status !== 'active' || plan.week_start === null) throw new ProblemException('plan_not_active');
  await tx.execute(
    sql`insert into app.plan_adaptations as a (user_id, plan_id, week_start, trigger)
        values (app.current_user_id(), ${planId}, ${plan.week_start}::date, 'manual')
        on conflict (plan_id, week_start) do update set status = 'pending', trigger = 'manual', requested_at = now()
          where a.status = 'failed'`,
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
 * Works the oldest pending adaptations, one at a time. A failure marks its row `failed` (the user can ask again), is
 * reported and doesn't stop the others. Returns the number worked.
 */
export async function adaptPendingPlans(deps: AdaptationDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ id: string; user_id: string }>(
      sql`select id, user_id from app.plan_adaptations where status = 'pending'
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
};

type Outcome = 'applied' | 'unchanged' | 'skipped' | 'gone';

/** Works one pending adaptation. Returns what became of it; throws (after marking it `failed`) if it failed. */
export async function adaptPlanWeek(deps: AdaptationDeps, userId: string, id: string): Promise<Outcome> {
  const result = await withWorkerTx(deps.db, userId, async (tx) => {
    // The egress gate's lock order: account, then consents (src/ai/egress.ts), then the job.
    await lockAccountStatus(tx, 'shared');
    const active = await isAccountActive(tx);
    const healthData = active && (await hasActiveConsent(tx, 'health_data'));
    const aiAllowed =
      healthData &&
      deps.models !== undefined &&
      (await hasActiveConsent(tx, AI_FEATURES.plan_adaptation.purpose)) &&
      (await withinQuota(tx, deps.quota));
    const job = (
      await tx.execute<Job>(
        sql`select a.plan_id, a.week_start::text, (now() at time zone p.time_zone)::date::text as today, p.locale
            from app.plan_adaptations a join app.profiles p on p.user_id = a.user_id
            where a.id = ${id} and a.status = 'pending'
            for update of a skip locked`,
      )
    ).rows[0];
    if (job === undefined || !active) return { outcome: 'gone' } as const;
    if (!healthData) {
      await complete(tx, id, { status: 'skipped' });
      return { outcome: 'skipped' } as const;
    }
    try {
      // A savepoint, so a SQL error still lets us mark the job failed.
      const outcome = await tx.transaction((sp) => adapt(deps, sp, userId, id, job, aiAllowed));
      return { outcome } as const;
    } catch (error) {
      await complete(tx, id, { status: 'failed' });
      return { outcome: 'failed', error } as const;
    }
  });
  if (result.outcome === 'failed') throw result.error;
  return result.outcome;
}

async function complete(
  tx: Transaction,
  id: string,
  fields: {
    status: 'applied' | 'unchanged' | 'skipped' | 'failed';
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

/** The past week's inputs, the decision, and the eased sessions written back. */
async function adapt(
  deps: AdaptationDeps,
  tx: Transaction,
  userId: string,
  id: string,
  job: Job,
  aiAllowed: boolean,
): Promise<'applied' | 'unchanged'> {
  const decision = adaptationDecision(await pastWeek(tx, job));
  // The week's open training sessions from today on; locked so an edit can't slip in between.
  const sessions = (await readSessions(
    tx,
    sql`s.plan_id = ${job.plan_id} and s.kind <> 'rest' and s.status in ('planned', 'moved')
        and s.date >= greatest(${job.week_start}::date, ${job.today}::date) and s.date < ${job.week_start}::date + 7
        and s.completed_activity_id is null and s.completed_workout_id is null`,
  )) as PlannedSession[];
  if (decision.reasons.length === 0 || sessions.length === 0) {
    await complete(tx, id, { status: 'unchanged', decision });
    return 'unchanged';
  }
  await tx.execute(
    sql`select 1 from app.planned_sessions where id in (${sql.join(
      sessions.map((s) => sql`${s.id}::uuid`),
      sql`, `,
    )}) for update`,
  );
  let adapted = adaptSessions(sessions, decision);
  let ai: { summary: string; prompt: string; modelId: string; locale: string } | undefined;
  if (aiAllowed) {
    const rewrite = await aiRewrite(deps, tx, userId, job, decision, sessions, adapted);
    if (rewrite !== undefined) {
      adapted = rewrite.sessions;
      ai = { summary: rewrite.summary, prompt: rewrite.prompt, modelId: rewrite.modelId, locale: job.locale };
    }
  }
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
                 ::float8 as unscored_share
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

async function aiRewrite(
  deps: AdaptationDeps,
  tx: Transaction,
  userId: string,
  job: Job,
  decision: AdaptationDecision,
  sessions: readonly PlannedSession[],
  suggested: readonly PlannedSession[],
): Promise<{ sessions: PlannedSession[]; summary: string; prompt: string; modelId: string } | undefined> {
  const form = await formOf(tx, job, decision);
  const valid = (output: AdaptedPlanOutput) => {
    const rewritten = rewrittenSessions(output, sessions, suggested);
    return (
      rewritten !== undefined &&
      output.summary.trim().length > 0 &&
      withinAdaptationBounds(sessions, rewritten, decision)
    );
  };
  let outcome;
  try {
    outcome = await runPrompt(
      // The gate holds in this transaction already (account and consents locked); the call runs in a savepoint.
      { db: deps.db, models: deps.models, beforeRetry: deps.beforeRetry, egress: (_u, _f, run) => tx.transaction(run) },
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
