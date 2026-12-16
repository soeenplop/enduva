import * as z from 'zod';

import { ActivitySport } from './activity.js';

// Training plans (task 4.1, ADR-0009, 03-domain-model → Plans & coach): a plan with its planned sessions, REST only
// (not synced). Request vocabularies are closed enums; response vocabularies that can grow are open strings with the
// known values in their description (ADR-0008). The value lists and ranges match the database checks
// (packages/db/src/schema/plan.ts). SI units: seconds, metres, metres per second, bpm, watts.

/** Most sessions one plan holds. */
export const PLAN_MAX_SESSIONS = 1000;
/** Longest plan and longest planned-session query range, in days (both ends inclusive). */
export const PLAN_MAX_DAYS = 366;

const text = (max: number) => z.string().trim().min(1).max(max);
/** A nullable field that may also be left out: absent means `null`. */
const orNull = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);
const day = z.iso.date();
const seconds = z.number().positive().max(86_400);
const metres = z.number().positive().max(1e6);
const zone = z.int().min(1).max(5);

const daysInclusive = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

export const PlanFocus = z.enum(['endurance', 'strength', 'hybrid']).meta({ id: 'PlanFocus' });
export type PlanFocus = z.output<typeof PlanFocus>;
export const PlanStatus = z.enum(['active', 'completed', 'archived']).meta({
  id: 'PlanStatus',
  description: 'Completion matching and the default session list use `active` plans only',
});
export type PlanStatus = z.output<typeof PlanStatus>;
export const PlannedSessionKind = z.enum(['endurance', 'strength', 'rest']).meta({ id: 'PlannedSessionKind' });
export type PlannedSessionKind = z.output<typeof PlannedSessionKind>;

// Targets ---------------------------------------------------------------------------------------------------------

const stepTargetMetrics = ['heart_rate_zone', 'heart_rate', 'speed', 'cadence', 'power'] as const;
const STEP_TARGET_METRICS_DOC =
  '`heart_rate_zone` (`zone` 1–5), or a range from `min` to `max`: `heart_rate` (bpm), `speed` (m/s, a pace as a speed), `cadence` (steps or revolutions per minute), `power` (W)';

/** The parts of the target schemas that differ between request (closed) and response (open, ADR-0008). */
function targetSchemas(metric: z.ZodType<string>, request: boolean) {
  const range = z.number().positive().max(10_000);
  const stepTargetObject = z.strictObject({
    metric,
    zone: orNull(zone),
    min: orNull(range),
    max: orNull(range),
  });
  const StepTarget = (
    request
      ? stepTargetObject.superRefine((t, ctx) => {
          if (t.metric === 'heart_rate_zone' ? t.zone === null || t.min !== null || t.max !== null : t.zone !== null)
            ctx.addIssue({ code: 'custom', message: '`zone` exactly for `heart_rate_zone`' });
          if (t.metric !== 'heart_rate_zone' && (t.min === null || t.max === null || t.min > t.max))
            ctx.addIssue({ code: 'custom', message: 'a range needs min <= max' });
        })
      : stepTargetObject
  ).meta({ description: `What the athlete aims for in a step: ${STEP_TARGET_METRICS_DOC}` });

  const stepFields = {
    durationS: orNull(seconds).meta({ description: 'The step ends after this time' }),
    distanceM: orNull(metres).meta({ description: 'The step ends after this distance' }),
    target: orNull(StepTarget),
  };
  const oneGoal = (s: { durationS: number | null; distanceM: number | null }) =>
    s.durationS === null || s.distanceM === null;
  const goalDoc = 'Ends after `durationS` or `distanceM` (at most one); neither: open, ended by the athlete';
  const stepObject = z.strictObject(stepFields);
  const WorkoutStep = (request ? stepObject.refine(oneGoal, 'durationS or distanceM') : stepObject).meta({
    description: `A warm-up or cool-down step. ${goalDoc}`,
  });
  const purpose = request
    ? z.enum(['work', 'recovery'])
    : z.string().meta({ description: 'Known values: `work`, `recovery`' });
  const intervalObject = z.strictObject({ purpose, ...stepFields });
  const IntervalStep = (request ? intervalObject.refine(oneGoal, 'durationS or distanceM') : intervalObject).meta({
    description: `A step of an interval block. ${goalDoc}`,
  });
  const IntervalBlock = z
    .strictObject({ iterations: z.int().min(1).max(99), steps: z.array(IntervalStep).min(1).max(20) })
    .meta({ description: 'Steps repeated `iterations` times' });
  const StructuredWorkout = z
    .strictObject({
      warmup: orNull(WorkoutStep),
      blocks: z.array(IntervalBlock).min(1).max(20),
      cooldown: orNull(WorkoutStep),
    })
    .meta({
      description:
        'A structured endurance workout: warm-up, interval blocks and cool-down, as WorkoutKit schedules it on the Watch (task 4.4)',
    });
  return { StepTarget, WorkoutStep, IntervalStep, IntervalBlock, StructuredWorkout };
}

const requestTargets = targetSchemas(z.enum(stepTargetMetrics), true);
const responseTargets = targetSchemas(
  z.string().meta({ description: `Known values: ${STEP_TARGET_METRICS_DOC}` }),
  false,
);

const targetFields = (workout: z.ZodType) => ({
  durationS: orNull(seconds).meta({ description: 'Planned duration of the whole session' }),
  distanceM: orNull(metres).meta({ description: 'Planned distance of the whole session' }),
  zone: orNull(zone).meta({ description: 'Planned heart-rate zone (1–5) of the whole session' }),
  workout: orNull(workout),
});

export const SessionTargets = z
  .strictObject(targetFields(requestTargets.StructuredWorkout))
  .meta({ id: 'SessionTargets', description: 'What a session aims for; every field optional' });
export type SessionTargets = z.output<typeof SessionTargets>;

export const SessionTargetsView = z
  .object(targetFields(responseTargets.StructuredWorkout))
  .meta({ id: 'SessionTargetsView', description: 'What a session aims for' });
export type SessionTargetsView = z.output<typeof SessionTargetsView>;

// Sessions --------------------------------------------------------------------------------------------------------

const sessionFields = {
  date: day.meta({ description: 'The local day it is planned for' }),
  sortOrder: z.int().min(0).max(100).default(0).meta({ description: 'Order among the sessions of one day' }),
  title: orNull(text(200)),
  notes: orNull(text(4000)),
  targets: SessionTargets.default({ durationS: null, distanceM: null, zone: null, workout: null }),
  routineId: orNull(z.uuid()).meta({
    description: 'The routine of a strength session (an Enduva routine, also one imported from Hevy)',
  }),
};

type SessionShape = {
  kind: PlannedSessionKind;
  sport: ActivitySport | null;
  targets: SessionTargets;
  routineId: string | null;
};

/** The kind's rules: an endurance session has a sport and no routine, strength no sport and no workout, rest nothing. */
function checkKind(s: SessionShape, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if ((s.kind === 'endurance') !== (s.sport !== null)) issue('sport', 'set exactly for `endurance`');
  if (s.kind !== 'strength' && s.routineId !== null) issue('routineId', 'only for `strength`');
  if (s.kind !== 'endurance' && s.targets.workout !== null) issue('targets', 'a workout only for `endurance`');
  if (s.kind === 'rest' && Object.values(s.targets).some((v) => v !== null)) issue('targets', 'none for `rest`');
}

/** A new session: in `POST /v1/plans` (`sessions`) and `POST /v1/plans/{id}/sessions`. */
export const PlannedSessionData = z
  .strictObject({
    ...sessionFields,
    kind: PlannedSessionKind,
    // Inline, not the `ActivitySport` component: a nullable `$ref` becomes `anyOf`, which the Swift generator drops.
    sport: orNull(z.enum(ActivitySport.options)).meta({
      description: 'The sport of an endurance session; null otherwise',
    }),
  })
  .superRefine(checkKind)
  .meta({ id: 'PlannedSessionData' });
export type PlannedSessionData = z.output<typeof PlannedSessionData>;

/**
 * Body of `PATCH /v1/planned-sessions/{id}`: the fields to change. `status` takes `skipped`, `done` (done without a
 * linked activity) or `planned` (reopens it, `moved` if it was moved); a link is set with `PUT …/completion`.
 */
export const PlannedSessionUpdate = z
  .strictObject({
    date: sessionFields.date.optional(),
    sortOrder: z.int().min(0).max(100).optional(),
    title: text(200).nullable().optional(),
    notes: text(4000).nullable().optional(),
    targets: SessionTargets.optional(),
    sport: ActivitySport.optional().meta({ description: 'Endurance sessions only' }),
    routineId: z.uuid().nullable().optional().meta({ description: 'Strength sessions only' }),
    status: z.enum(['planned', 'skipped', 'done']).optional(),
  })
  .meta({ id: 'PlannedSessionUpdate' });
export type PlannedSessionUpdate = z.output<typeof PlannedSessionUpdate>;

/** Body of `PUT /v1/planned-sessions/{id}/completion`: the activity (endurance) or workout (strength) that did it. */
export const PlannedSessionCompletion = z
  .strictObject({ activityId: orNull(z.uuid()), workoutId: orNull(z.uuid()) })
  .refine((c) => (c.activityId === null) !== (c.workoutId === null), 'exactly one of activityId and workoutId')
  .meta({ id: 'PlannedSessionCompletion' });
export type PlannedSessionCompletion = z.output<typeof PlannedSessionCompletion>;

export const PlannedSession = z
  .object({
    id: z.uuid(),
    planId: z.uuid(),
    date: day,
    originalDate: day.nullable().meta({ description: 'The day it was planned for before its first move' }),
    sortOrder: z.int(),
    kind: z.string().meta({ description: 'Known values: `endurance`, `strength`, `rest`' }),
    sport: z.string().nullable().meta({ description: 'An activity sport (`ActivitySport`) for endurance sessions' }),
    title: z.string().nullable(),
    notes: z.string().nullable(),
    targets: SessionTargetsView,
    routineId: z.uuid().nullable(),
    status: z.string().meta({
      description:
        'Known values: `planned`, `moved` (moved to `date` and still to do), `done`, `skipped`. `planned` and `moved` are open',
    }),
    completedActivityId: z.uuid().nullable().meta({ description: 'The activity that completed it' }),
    completedWorkoutId: z.uuid().nullable().meta({ description: 'The strength workout that completed it' }),
    completionSource: z.string().nullable().meta({
      description:
        'How the activity or workout was linked: `auto` (completion matching when it was recorded) or `manual`; null without a link',
    }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'PlannedSession' });
export type PlannedSession = z.output<typeof PlannedSession>;

export const PlannedSessionList = z.object({ items: z.array(PlannedSession) }).meta({ id: 'PlannedSessionList' });
export type PlannedSessionList = z.output<typeof PlannedSessionList>;

/** Query of `GET /v1/planned-sessions`. */
export const PlannedSessionListQuery = z
  .strictObject({
    from: day.meta({ description: 'First day, inclusive' }),
    to: day.meta({ description: `Last day, inclusive; at most ${PLAN_MAX_DAYS} days after \`from\`` }),
    planId: z.uuid().optional().meta({ description: 'Only this plan’s sessions, whatever its status' }),
  })
  .refine((q) => q.to >= q.from && daysInclusive(q.from, q.to) <= PLAN_MAX_DAYS, {
    message: 'invalid range',
    path: ['to'],
  });
export type PlannedSessionListQuery = z.output<typeof PlannedSessionListQuery>;

// Plans -----------------------------------------------------------------------------------------------------------

const planFields = {
  name: text(200),
  goal: orNull(text(2000)).meta({ description: 'The goal in the user’s own words' }),
  focus: PlanFocus,
  startDate: day,
  endDate: day.meta({ description: `The last day, inclusive; at most ${PLAN_MAX_DAYS} days in all` }),
};

const validRange = (p: { startDate: string; endDate: string }) =>
  p.endDate >= p.startDate && daysInclusive(p.startDate, p.endDate) <= PLAN_MAX_DAYS;

/** Body of `POST /v1/plans`: a new `active`, `manual` plan, optionally with its sessions. */
export const PlanCreate = z
  .strictObject({
    ...planFields,
    sessions: z.array(PlannedSessionData).max(PLAN_MAX_SESSIONS).default([]),
  })
  .refine(validRange, { message: 'invalid range', path: ['endDate'] })
  .meta({ id: 'PlanCreate' });
export type PlanCreate = z.output<typeof PlanCreate>;

/** Body of `PATCH /v1/plans/{id}`: the fields to change. */
export const PlanUpdate = z
  .strictObject({
    name: planFields.name.optional(),
    goal: text(2000).nullable().optional(),
    focus: PlanFocus.optional(),
    status: PlanStatus.optional(),
    startDate: day.optional(),
    endDate: day.optional(),
  })
  .meta({ id: 'PlanUpdate' });
export type PlanUpdate = z.output<typeof PlanUpdate>;

export const TrainingPlan = z
  .object({
    id: z.uuid(),
    name: z.string(),
    goal: z.string().nullable(),
    focus: z.string().meta({ description: 'Known values: `endurance`, `strength`, `hybrid`' }),
    status: z.string().meta({
      description:
        'Known values: `draft` (a generated plan not accepted yet; only the draft endpoints serve it), `active`, `completed`, `archived`',
    }),
    source: z.string().meta({ description: 'Known values: `manual` (made by the user), `ai` (generated)' }),
    startDate: day,
    endDate: day,
    aiPrompt: z.string().nullable().meta({ description: 'The prompt that generated an `ai` plan, `<id>@<version>`' }),
    aiModel: z.string().nullable().meta({ description: 'The model that generated an `ai` plan' }),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'TrainingPlan' });
export type TrainingPlan = z.output<typeof TrainingPlan>;

// Adaptations -----------------------------------------------------------------------------------------------------

/** A changed session of an adaptation: its targets before and after. */
export const PlanAdaptationChange = z
  .object({
    sessionId: z.uuid(),
    date: day,
    title: z.string().nullable(),
    before: SessionTargetsView,
    after: SessionTargetsView,
  })
  .meta({ id: 'PlanAdaptationChange' });
export type PlanAdaptationChange = z.output<typeof PlanAdaptationChange>;

/** The weekly adaptation of a plan (task 4.5): why and how the week's open sessions were eased. */
export const PlanAdaptation = z
  .object({
    id: z.uuid(),
    planId: z.uuid(),
    weekStart: day.meta({
      description: 'The first day of the plan week it adapts (7-day blocks from the plan’s start)',
    }),
    status: z.string().meta({
      description:
        'Known values: `pending` (waiting for the worker), `applied` (sessions eased), `unchanged` (nothing called for a change), `skipped` (no health-data consent when it ran), `failed`',
    }),
    trigger: z.string().meta({ description: 'Known values: `scheduled` (the weekly run), `manual` (the user asked)' }),
    reasons: z.array(z.string()).meta({
      description:
        'Why the week was eased. Known values: `missed_week` (under a quarter of the past week done), `low_completion` (under 60 %), `high_rpe` (average RPE 8 or more), `high_fatigue` (form, TSB, far below zero). A low-confidence load series never is one',
    }),
    volumePercent: z.int().nullable().meta({ description: 'The share of the planned volume kept; null until decided' }),
    maxZone: z.int().nullable().meta({ description: 'The highest heart-rate zone the week targets; null for no cap' }),
    summary: z.string().nullable().meta({ description: 'A short AI explanation in the user’s language, if any' }),
    changes: z.array(PlanAdaptationChange).meta({ description: 'The eased sessions, by day' }),
    prompt: z.string().nullable(),
    model: z.string().nullable(),
    requestedAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'PlanAdaptation' });
export type PlanAdaptation = z.output<typeof PlanAdaptation>;

export const TrainingPlanDetail = TrainingPlan.extend({
  sessions: z.array(PlannedSession).meta({ description: 'By day, then order' }),
  adaptation: PlanAdaptation.optional().meta({
    description: 'The latest weekly adaptation, if any; only with an active `health_data` consent',
  }),
}).meta({ id: 'TrainingPlanDetail' });
export type TrainingPlanDetail = z.output<typeof TrainingPlanDetail>;

/** Body of `GET /v1/plans/draft`: the user's generated plan waiting to be accepted or discarded, if any. */
export const TrainingPlanDraft = z
  .object({
    // Optional, not nullable: a nullable `$ref` would become `anyOf`, which the Swift generator drops.
    plan: TrainingPlanDetail.optional().meta({
      description:
        'The newest draft of the last 7 days; left out without one. An older draft is stale and replaced by the next generation',
    }),
  })
  .meta({ id: 'TrainingPlanDraft' });
export type TrainingPlanDraft = z.output<typeof TrainingPlanDraft>;

export const TrainingPlanList = z.object({ items: z.array(TrainingPlan) }).meta({ id: 'TrainingPlanList' });
export type TrainingPlanList = z.output<typeof TrainingPlanList>;

/** `true` when `startDate`–`endDate` is a valid plan range. */
export const isValidPlanRange = validRange;
