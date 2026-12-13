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
// activity or workout is deleted. Row-level security, grants and triggers are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const trainingPlanFocuses = ['endurance', 'strength', 'hybrid'] as const;
export const trainingPlanStatuses = ['active', 'completed', 'archived'] as const;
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
