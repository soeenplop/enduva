import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { activities } from './activity.js';
import { app } from './app.js';

// Public share links and user-defined privacy zones (task 1.10a). Row-level security, grants, triggers and the
// narrow SECURITY DEFINER lookup function for public shares are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Circular area around a sensitive location (home, work) whose GPS points are redacted from shared routes and share
 * previews. Evaluated dynamically against the user's current zones on every preview and public share read.
 */
export const privacyZones = app.table(
  'privacy_zones',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    centerLat: doublePrecision('center_lat').notNull(),
    centerLng: doublePrecision('center_lng').notNull(),
    radiusM: integer('radius_m').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('privacy_zones_user_id_idx').on(t.userId, t.createdAt),
    check('privacy_zones_label_check', sql`length(btrim(${t.label})) between 1 and 80 and length(${t.label}) <= 80`),
    check('privacy_zones_lat_check', sql`${t.centerLat} between -90 and 90`),
    check('privacy_zones_lng_check', sql`${t.centerLng} between -180 and 180`),
    check('privacy_zones_radius_m_check', sql`${t.radiusM} between 100 and 5000`),
  ],
);

/**
 * Explicit per-activity public share link (at most one active share per activity). Revoking deletes the row so the
 * public endpoint immediately returns 404 and re-sharing issues a fresh 256-bit random URL token.
 */
export const activityShares = app.table(
  'activity_shares',
  {
    activityId: uuid('activity_id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** High-entropy opaque URL token (256-bit base64url). Never logged and omitted from data exports. */
    token: text('token').notNull(),
    /** Route is hidden by default (`false`). */
    includeRoute: boolean('include_route').notNull().default(false),
    /** Heart rate (summary and splits) is hidden by default (`false`). */
    includeHeartRate: boolean('include_heart_rate').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // The activity of the same user: a foreign key alone is checked without row-level security.
    foreignKey({ columns: [t.activityId, t.userId], foreignColumns: [activities.id, activities.userId] }).onDelete(
      'cascade',
    ),
    uniqueIndex('activity_shares_token_key').on(t.token),
    index('activity_shares_user_id_idx').on(t.userId),
    check(
      'activity_shares_token_check',
      sql`length(${t.token}) between 32 and 128 and ${t.token} ~ '^[A-Za-z0-9_-]+$'`,
    ),
  ],
);
