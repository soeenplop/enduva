import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activities } from './activity.js';
import { app } from './app.js';
import { workouts } from './strength.js';

// AI (tasks 1.8, 1.9, 3.8a, #520). Row-level security, grants and the worker's scan policy are hand-written SQL in
// supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const activityAnalysisStatuses = ['pending', 'ready', 'failed'] as const;

/** One record per provider call that was sent (02-architecture → Cost control). Quotas count these. */
export const aiUsage = app.table(
  'ai_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    feature: text('feature').notNull(),
    /** `<id>@<version>` of the prompt. */
    prompt: text('prompt').notNull(),
    modelId: text('model_id').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('ai_usage_quota_idx').on(t.userId, t.createdAt)],
);

/**
 * The AI analysis of an activity (task 1.9). A `pending` row is the worker's queue entry; `ready` carries the text
 * and the prompt, model and language that produced it. No row: none was requested.
 */
export const activityAnalyses = app.table(
  'activity_analyses',
  {
    activityId: uuid('activity_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    status: text('status', { enum: activityAnalysisStatuses }).notNull(),
    text: text('text'),
    prompt: text('prompt'),
    modelId: text('model_id'),
    locale: text('locale', { enum: ['de', 'en'] }),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    // The activity of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.activityId, t.userId], foreignColumns: [activities.id, activities.userId] }).onDelete(
      'cascade',
    ),
    index('activity_analyses_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.status} = 'pending'`),
    check('activity_analyses_status_check', sql`${t.status} in (${inList(activityAnalysisStatuses)})`),
    check('activity_analyses_ready_check', sql`${t.status} <> 'ready' or ${t.text} is not null`),
  ],
);

/**
 * The AI analysis of a strength workout (#520), like `activity_analyses`: a `pending` row is the worker's queue entry;
 * `ready` carries the text and the prompt, model and language that produced it. No row: none was requested.
 */
export const workoutAnalyses = app.table(
  'workout_analyses',
  {
    workoutId: uuid('workout_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    status: text('status', { enum: activityAnalysisStatuses }).notNull(),
    text: text('text'),
    prompt: text('prompt'),
    modelId: text('model_id'),
    locale: text('locale', { enum: ['de', 'en'] }),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    // The workout of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.workoutId, t.userId], foreignColumns: [workouts.id, workouts.userId] }).onDelete(
      'cascade',
    ),
    index('workout_analyses_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.status} = 'pending'`),
    check('workout_analyses_status_check', sql`${t.status} in (${inList(activityAnalysisStatuses)})`),
    check('workout_analyses_ready_check', sql`${t.status} <> 'ready' or ${t.text} is not null`),
  ],
);

export const aiRecognitionStatuses = ['awaiting_upload', 'pending', 'ready', 'failed'] as const;
export const aiRecognitionErrors = [
  'upload_missing',
  'photo_missing',
  'invalid_photo',
  'consent_required',
  'output_invalid',
  'internal_error',
] as const;

/**
 * An AI food recognition (task 3.8a): a meal photo and/or a description becomes items with estimated grams and
 * nutrients plus clarifying questions; the user's answers refine the items once. A `pending` row is the worker's
 * queue entry: the first call when `answers` is null, the refinement otherwise. The photo is a `meal-photos` object
 * (`<user_id>/<id>`), deleted right after the first call.
 */
export const aiRecognitions = app.table(
  'ai_recognitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    status: text('status', { enum: aiRecognitionStatuses }).notNull(),
    /** Whether a photo was (or is to be) uploaded. */
    photo: boolean('photo').notNull(),
    /** The user's description of the meal, if any. */
    inputText: text('input_text'),
    /** The first call's items and questions. */
    items: jsonb('items'),
    questions: jsonb('questions'),
    /** The user's answers to the questions, and the items the refinement made of them. */
    answers: jsonb('answers'),
    refinedItems: jsonb('refined_items'),
    /**
     * Dishes (#612): the groups of `items` and `refined_items`. `dishes` is `[]` from the start for a client that reads
     * dishes, `null` otherwise (then each dish is one item).
     */
    dishes: jsonb('dishes'),
    refinedDishes: jsonb('refined_dishes'),
    /** The first estimate's dishes and items as the refinement sees them (names and grams), for every client. */
    estimate: jsonb('estimate'),
    error: text('error', { enum: aiRecognitionErrors }),
    /** Language, prompt and model of the latest call. */
    locale: text('locale', { enum: ['de', 'en'] }),
    prompt: text('prompt'),
    modelId: text('model_id'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    /** When a worker claimed the pending call; null while unclaimed. A call is claimed once, so it is sent once. */
    claimedAt: timestamptz('claimed_at'),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    index('ai_recognitions_user_idx').on(t.userId, t.createdAt),
    index('ai_recognitions_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.status} = 'pending'`),
    check('ai_recognitions_status_check', sql`${t.status} in (${inList(aiRecognitionStatuses)})`),
    check('ai_recognitions_error_check', sql`${t.error} is null or ${t.error} in (${inList(aiRecognitionErrors)})`),
    check('ai_recognitions_input_check', sql`${t.photo} or ${t.inputText} is not null`),
    check('ai_recognitions_ready_check', sql`${t.status} <> 'ready' or ${t.items} is not null`),
    check('ai_recognitions_failed_check', sql`(${t.status} = 'failed') = (${t.error} is not null)`),
  ],
);

export const overallAnalysisStatuses = ['pending', 'ready', 'failed'] as const;

/**
 * A version of the overall AI analysis (#520): every generation is a new row, so older ones stay viewable. A
 * `pending` row is the worker's queue entry (at most one per user); `ready` carries the structured output, the input
 * window it was built from and the prompt, model and language that produced it.
 */
export const overallAnalyses = app.table(
  'overall_analyses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    status: text('status', { enum: overallAnalysisStatuses }).notNull(),
    /** The input window: `{ from, to }` (local days) and the context blocks sent and dropped. No user data. */
    inputSummary: jsonb('input_summary'),
    /** `{ assessment, risks, focus, training, nutrition }`. */
    output: jsonb('output'),
    locale: text('locale', { enum: ['de', 'en'] }),
    prompt: text('prompt'),
    modelId: text('model_id'),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    index('overall_analyses_user_idx').on(t.userId, t.requestedAt),
    uniqueIndex('overall_analyses_one_pending_key')
      .on(t.userId)
      .where(sql`${t.status} = 'pending'`),
    index('overall_analyses_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.status} = 'pending'`),
    check('overall_analyses_status_check', sql`${t.status} in (${inList(overallAnalysisStatuses)})`),
    check(
      'overall_analyses_ready_check',
      sql`${t.status} <> 'ready' or (${t.output} is not null and ${t.inputSummary} is not null)`,
    ),
  ],
);
