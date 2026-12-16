import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  jsonb,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activitySports } from './activity.js';
import { app } from './app.js';

// Training plans (task 4.1, ADR-0009, docs/plan/03-domain-model.md → Plans & coach): a plan and its planned sessions,
// written over REST (not synced). A session is completed by at most one activity or strength workout, linked
// automatically when one is written on the session's day (or one day late) or by the user. Activities and workouts are
// referenced without a foreign key: they are soft-deleted and purged later, and the API unlinks a session when its
// activity or workout is deleted. Row-level security, grants and triggers are hand-written SQL in db/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const trainingPlanFocuses = ['endurance', 'strength', 'hybrid'] as const;
/**
 * `draft`: a generated plan the user hasn't accepted yet (#695). Only the draft endpoints read it; everything that
 * reads plans or sessions otherwise leaves drafts out.
 */
export const trainingPlanStatuses = ['draft', 'active', 'completed', 'archived'] as const;
/** `ai`: written by the plan generation (task 4.2); REST creates `manual` plans only. */
export const trainingPlanSources = ['manual', 'ai'] as const;
export const plannedSessionKinds = ['endurance', 'strength', 'rest'] as const;
/** `planned` and `moved` are open: `moved` is a session moved to another day that is still to do. */
export const plannedSessionStatuses = ['planned', 'done', 'skipped', 'moved'] as const;
/** `auto`: linked by completion matching on ingest; `manual`: linked by the user. */
export const plannedSessionCompletionSources = ['auto', 'manual'] as const;

export const trainingPlans = app.table(
  'training_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The user's goal in their own words. */
    goal: text('goal'),
    focus: text('focus', { enum: trainingPlanFocuses }).notNull(),
    status: text('status', { enum: trainingPlanStatuses }).notNull().default('active'),
    source: text('source', { enum: trainingPlanSources }).notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    /** Inclusive. */
    endDate: date('end_date', { mode: 'string' }).notNull(),
    /** The prompt (`<id>@<version>`) that generated an `ai` plan (task 4.2); null for `manual` plans. */
    aiPrompt: text('ai_prompt'),
    /** The model that generated an `ai` plan; null for `manual` plans. */
    aiModel: text('ai_model'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('training_plans_user_id_idx').on(t.userId, t.startDate),
    // The target of planned_sessions' owner check.
    unique('training_plans_id_user_id_key').on(t.id, t.userId),
    check('training_plans_name_check', sql`length(btrim(${t.name})) between 1 and 200 and length(${t.name}) <= 200`),
    check('training_plans_goal_check', sql`length(${t.goal}) between 1 and 2000`),
    check('training_plans_focus_check', sql`${t.focus} in (${inList(trainingPlanFocuses)})`),
    check('training_plans_status_check', sql`${t.status} in (${inList(trainingPlanStatuses)})`),
    check('training_plans_source_check', sql`${t.source} in (${inList(trainingPlanSources)})`),
    check(
      'training_plans_ai_check',
      // Both on `ai` plans, neither on `manual` ones; each branch is true or false, never null.
      sql`case when ${t.source} = 'ai'
        then ${t.aiPrompt} is not null and ${t.aiModel} is not null
          and length(${t.aiPrompt}) <= 200 and length(${t.aiModel}) <= 200
        else ${t.aiPrompt} is null and ${t.aiModel} is null end`,
    ),
    // Only generated plans start as drafts.
    check('training_plans_draft_check', sql`${t.status} <> 'draft' or ${t.source} = 'ai'`),
    check('training_plans_dates_check', sql`${t.endDate} >= ${t.startDate} and ${t.endDate} - ${t.startDate} < 366`),
  ],
);

export const plannedSessions = app.table(
  'planned_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    planId: uuid('plan_id').notNull(),
    /** The local day it is planned for. */
    date: date('date', { mode: 'string' }).notNull(),
    /** The day it was planned for before its first move; null while never moved. */
    originalDate: date('original_date', { mode: 'string' }),
    /** Order among the sessions of one day. */
    sortOrder: smallint('sort_order').notNull().default(0),
    kind: text('kind', { enum: plannedSessionKinds }).notNull(),
    /** The activity sport of an endurance session; null otherwise. */
    sport: text('sport', { enum: activitySports }),
    title: text('title'),
    notes: text('notes'),
    /** Duration, distance, intensity and the structured workout (packages/contracts → SessionTargets), validated by the API. */
    targets: jsonb('targets')
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** The routine of a strength session. No foreign key: the routine can be deleted, the session stays. */
    routineId: uuid('routine_id'),
    status: text('status', { enum: plannedSessionStatuses }).notNull().default('planned'),
    completedActivityId: uuid('completed_activity_id'),
    completedWorkoutId: uuid('completed_workout_id'),
    completionSource: text('completion_source', { enum: plannedSessionCompletionSources }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('planned_sessions_user_date_idx').on(t.userId, t.date),
    index('planned_sessions_plan_id_idx').on(t.planId, t.date),
    // One activity or workout completes at most one session.
    uniqueIndex('planned_sessions_completed_activity_key')
      .on(t.completedActivityId)
      .where(sql`${t.completedActivityId} is not null`),
    uniqueIndex('planned_sessions_completed_workout_key')
      .on(t.completedWorkoutId)
      .where(sql`${t.completedWorkoutId} is not null`),
    // The plan of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.planId, t.userId], foreignColumns: [trainingPlans.id, trainingPlans.userId] }).onDelete(
      'cascade',
    ),
    check('planned_sessions_kind_check', sql`${t.kind} in (${inList(plannedSessionKinds)})`),
    check('planned_sessions_sport_check', sql`${t.sport} in (${inList(activitySports)})`),
    check(
      'planned_sessions_kind_fields_check',
      sql`case ${t.kind}
        when 'endurance' then ${t.sport} is not null and ${t.routineId} is null
        when 'strength' then ${t.sport} is null
        else ${t.sport} is null and ${t.routineId} is null end`,
    ),
    check('planned_sessions_sort_order_check', sql`${t.sortOrder} between 0 and 100`),
    check(
      'planned_sessions_text_check',
      sql`length(btrim(${t.title})) between 1 and 200 and length(${t.title}) <= 200 and length(${t.notes}) between 1 and 4000`,
    ),
    check('planned_sessions_targets_check', sql`jsonb_typeof(${t.targets}) = 'object'`),
    check('planned_sessions_status_check', sql`${t.status} in (${inList(plannedSessionStatuses)})`),
    check('planned_sessions_moved_check', sql`(${t.status} = 'moved') <= (${t.originalDate} is not null)`),
    check(
      'planned_sessions_completion_check',
      sql`(${t.completedActivityId} is null or ${t.completedWorkoutId} is null)
        and (${t.completedActivityId} is null or ${t.kind} = 'endurance')
        and (${t.completedWorkoutId} is null or ${t.kind} = 'strength')
        and ((${t.completedActivityId} is not null or ${t.completedWorkoutId} is not null) = (${t.completionSource} is not null))
        and (${t.completionSource} is null or ${t.status} = 'done')`,
    ),
  ],
);

export const planAdaptationStatuses = ['pending', 'applied', 'unchanged', 'skipped', 'failed'] as const;
/** `scheduled`: queued by the worker's weekly run; `manual`: requested by the user. */
export const planAdaptationTriggers = ['scheduled', 'manual'] as const;

/**
 * The weekly adaptation of a plan (task 4.5, ADR-0009 → Adaptation): one row per plan and week, which is also its job
 * queue. A `pending` row is worked by the worker: it decides from the past week (packages/domain → plan/adaptation),
 * eases the week's open sessions and records what changed (`applied`), or records that nothing needed to change
 * (`unchanged`) or could be decided (`skipped`: no health-data consent). `changes` holds each changed session's targets
 * before and after, so the user sees what changed and why. Row-level security and grants are in db/migrations.
 */
export const planAdaptations = app.table(
  'plan_adaptations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    planId: uuid('plan_id').notNull(),
    /** The first day of the plan week it adapts (a 7-day block counted from the plan's start). */
    weekStart: date('week_start', { mode: 'string' }).notNull(),
    status: text('status', { enum: planAdaptationStatuses }).notNull().default('pending'),
    trigger: text('trigger', { enum: planAdaptationTriggers }).notNull(),
    /** Reason codes (`AdaptationReason`), empty when unchanged. */
    reasons: text('reasons')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The share of the planned volume kept, in percent; null until decided. */
    volumePercent: smallint('volume_percent'),
    /** The highest heart-rate zone the week may target; null for no cap. */
    maxZone: smallint('max_zone'),
    /** The model's short explanation in the user's language; null without one (deterministic adaptation). */
    summary: text('summary'),
    /** The changed sessions: `[{ sessionId, date, title, before, after }]` with `before`/`after` session targets. */
    changes: jsonb('changes')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** The prompt and model of the explanation, both or neither. */
    prompt: text('prompt'),
    modelId: text('model_id'),
    locale: text('locale'),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    // One adaptation per plan week: the worker's weekly run and the user's request are idempotent.
    uniqueIndex('plan_adaptations_plan_week_key').on(t.planId, t.weekStart),
    index('plan_adaptations_user_idx').on(t.userId, t.requestedAt),
    index('plan_adaptations_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.status} = 'pending'`),
    foreignKey({ columns: [t.planId, t.userId], foreignColumns: [trainingPlans.id, trainingPlans.userId] }).onDelete(
      'cascade',
    ),
    check('plan_adaptations_status_check', sql`${t.status} in (${inList(planAdaptationStatuses)})`),
    check('plan_adaptations_trigger_check', sql`${t.trigger} in (${inList(planAdaptationTriggers)})`),
    check('plan_adaptations_volume_check', sql`${t.volumePercent} between 1 and 100`),
    check('plan_adaptations_zone_check', sql`${t.maxZone} between 1 and 5`),
    check('plan_adaptations_summary_check', sql`length(${t.summary}) between 1 and 2000`),
    check('plan_adaptations_changes_check', sql`jsonb_typeof(${t.changes}) = 'array'`),
    check(
      'plan_adaptations_ai_check',
      sql`(${t.prompt} is null) = (${t.modelId} is null) and (${t.prompt} is null) = (${t.summary} is null)
        and length(${t.prompt}) <= 200 and length(${t.modelId}) <= 200 and ${t.locale} in ('de', 'en')`,
    ),
  ],
);
