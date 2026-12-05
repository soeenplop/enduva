import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activities } from './activity.js';
import { app } from './app.js';

// AI (tasks 1.8, 1.9). Row-level security, grants and the worker's scan policy are hand-written SQL in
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
