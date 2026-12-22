import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Admin area (task 5.3, ADR-0012): global feature flags, per-user AI quota overrides and the audit log of admin
// actions. Row-level security, grants and the admin functions are hand-written SQL in db/migrations; drizzle-kit only
// generates the DDL below.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** The flags the admin area can switch. `ai_kill_switch`: on stops every AI provider call at the egress gate. */
export const featureFlagKeys = ['ai_kill_switch'] as const;

/** Global switches, one row per flag that was ever set; a missing row means off. Written only by an admin function. */
export const featureFlags = app.table(
  'feature_flags',
  {
    key: text('key', { enum: featureFlagKeys }).primaryKey(),
    enabled: boolean('enabled').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
    /** The admin who set it. No foreign key: the flag outlives that account. */
    updatedBy: uuid('updated_by'),
  },
  (t) => [check('feature_flags_key_check', sql`${t.key} in ('ai_kill_switch')`)],
);

/** A user's AI calls per 24 hours when it differs from the default (`AI_DAILY_QUOTA`). Set by an admin. */
export const aiQuotaOverrides = app.table(
  'ai_quota_overrides',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    dailyQuota: integer('daily_quota').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
    /** The admin who set it. No foreign key: the override outlives that account. */
    updatedBy: uuid('updated_by').notNull(),
  },
  (t) => [check('ai_quota_overrides_quota_check', sql`${t.dailyQuota} between 0 and 10000`)],
);

/** What an admin action can be. */
export const adminActions = ['ai_quota_set', 'ai_quota_cleared', 'entitlement_set', 'feature_flag_set'] as const;

/**
 * Who did what when in the admin area. Append-only; written only by the admin functions. An entry outlives both
 * accounts (accountability), but loses the target's ID with that account; `details` holds the new values, never
 * health data.
 */
export const adminAuditLog = app.table(
  'admin_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorId: uuid('actor_id').notNull(),
    action: text('action', { enum: adminActions }).notNull(),
    /** Set to null when that account is deleted: the entry stays, the link to the person goes. */
    targetUserId: uuid('target_user_id').references(() => profiles.userId, { onDelete: 'set null' }),
    details: jsonb('details').notNull().default({}),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('admin_audit_log_created_idx').on(t.createdAt),
    check(
      'admin_audit_log_action_check',
      sql`${t.action} in ('ai_quota_set', 'ai_quota_cleared', 'entitlement_set', 'feature_flag_set')`,
    ),
    check('admin_audit_log_details_check', sql`jsonb_typeof(${t.details}) = 'object'`),
  ],
);
