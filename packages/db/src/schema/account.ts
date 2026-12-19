import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  jsonb,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { app } from './app.js';

// Account tables (docs/plan/03-domain-model.md → Account, Sync → devices).
// Row-level security, grants and triggers for these tables are hand-written SQL in
// db/migrations (ADR-0002); drizzle-kit only generates the DDL below.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

const createdAt = timestamptz('created_at').notNull().defaultNow();
const updatedAt = timestamptz('updated_at').notNull().defaultNow();
/** Optimistic-concurrency version (ETag / If-Match); bumped by a trigger on every update. */
const version = bigint('version', { mode: 'number' }).notNull().default(1);

/** Onboarding goals; the API contract lists the same values. */
export const profileGoals = ['endurance', 'strength', 'weight_loss', 'general_fitness'] as const;

/** Where a consent was granted or withdrawn. */
export const consentSources = ['web', 'ios'] as const;

const userIdRef = () =>
  uuid('user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' });

export const profiles = app.table(
  'profiles',
  {
    /** The Supabase Auth user ID. No foreign key: Auth is another database (ADR-0010 → Account lock). */
    userId: uuid('user_id').primaryKey(),
    displayName: text('display_name'),
    avatarPath: text('avatar_path'),
    birthDate: date('birth_date', { mode: 'string' }),
    sex: text('sex', { enum: ['female', 'male'] }),
    heightCm: real('height_cm'),
    /** When the height was last written, stamped by the database (the health-data purge decides by it, issue #212). */
    heightUpdatedAt: timestamptz('height_updated_at'),
    locale: text('locale', { enum: ['de', 'en'] })
      .notNull()
      .default('de'),
    /**
     * When the user last chose `locale` (#517): null while it is still the column default, which nobody chose, so a
     * client applies the profile's language only once this is set.
     */
    localeSetAt: timestamptz('locale_set_at'),
    foodSearch: jsonb('food_search')
      .$type<{ country: string; retailers: string[] }>()
      .notNull()
      .default({ country: 'DACH', retailers: [] }),
    timeZone: text('time_zone').notNull().default('Europe/Berlin'),
    role: text('role', { enum: ['user', 'admin'] })
      .notNull()
      .default('user'),
    onboardingCompletedAt: timestamptz('onboarding_completed_at'),
    /** The scale of the user's training load (#699): Banister's TRIMP^exp (default) or the TSS family (ADR-0006). */
    hrMaxFormula: text('hr_max_formula', {
      enum: ['nes', 'tanaka', 'robergs', 'haskell', 'londeree', 'miller', 'wohlfart', 'observed'],
    })
      .notNull()
      .default('nes'),
    loadModel: text('load_model', { enum: ['trimp', 'tss'] })
      .notNull()
      .default('trimp'),
    /** Training goals picked in onboarding (task 0.13a), any subset of `profileGoals`. */
    goals: text('goals', { enum: profileGoals })
      .array()
      .notNull()
      .default(sql`'{}'`),
    version,
    createdAt,
    updatedAt,
  },
  (t) => [
    check('profiles_sex_check', sql`${t.sex} in ('female', 'male')`),
    check('profiles_height_cm_check', sql`${t.heightCm} between 50 and 300`),
    check('profiles_locale_check', sql`${t.locale} in ('de', 'en')`),
    check('profiles_role_check', sql`${t.role} in ('user', 'admin')`),
    check(
      'profiles_hr_max_formula_check',
      sql`${t.hrMaxFormula} in ('nes', 'tanaka', 'robergs', 'haskell', 'londeree', 'miller', 'wohlfart', 'observed')`,
    ),
    check('profiles_load_model_check', sql`${t.loadModel} in ('trimp', 'tss')`),
    check(
      'profiles_goals_check',
      sql`${t.goals} <@ array[${sql.raw(profileGoals.map((goal) => `'${goal}'`).join(', '))}]::text[]`,
    ),
  ],
);

export const userSettings = app.table(
  'user_settings',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    theme: text('theme', { enum: ['system', 'light', 'dark'] })
      .notNull()
      .default('system'),
    /** ISO weekday the calendar week starts on: 1 = Monday … 7 = Sunday. */
    weekStart: smallint('week_start').notNull().default(1),
    units: text('units', { enum: ['metric', 'imperial'] })
      .notNull()
      .default('metric'),
    waterMl: smallint('water_ml').notNull().default(0),
    appleStatus: jsonb('apple_status').$type<{ healthRequested: boolean; workoutEnabled: boolean }>(),
    notificationPrefs: jsonb('notification_prefs').$type<Record<string, boolean>>().notNull().default({}),
    healthSync: jsonb('health_sync').$type<Record<string, unknown>>().notNull().default({}),
    version,
    createdAt,
    updatedAt,
  },
  (t) => [
    check('user_settings_units_check', sql`${t.units} in ('metric','imperial')`),
    check('user_settings_water_check', sql`${t.waterMl} between 0 and 10000`),
    check('user_settings_theme_check', sql`${t.theme} in ('system', 'light', 'dark')`),
    check('user_settings_week_start_check', sql`${t.weekStart} between 1 and 7`),
  ],
);

export const entitlements = app.table(
  'entitlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userIdRef(),
    tier: text('tier', { enum: ['free', 'premium'] }).notNull(),
    source: text('source', { enum: ['manual', 'app_store', 'web'] }).notNull(),
    /** Store-side identifier, e.g. the App Store original transaction ID. */
    externalId: text('external_id'),
    validFrom: timestamptz('valid_from').notNull().defaultNow(),
    validUntil: timestamptz('valid_until'),
    createdAt,
    updatedAt,
  },
  (t) => [
    index('entitlements_user_id_idx').on(t.userId),
    uniqueIndex('entitlements_source_external_id_key').on(t.source, t.externalId),
    check('entitlements_tier_check', sql`${t.tier} in ('free', 'premium')`),
    check('entitlements_source_check', sql`${t.source} in ('manual', 'app_store', 'web')`),
    check('entitlements_validity_check', sql`${t.validUntil} is null or ${t.validUntil} > ${t.validFrom}`),
  ],
);

/**
 * Purpose-specific, versioned consent. Revoking sets `revoked_at`, which the database stamps and never lets change
 * again; granting again inserts a new row. Each row is one grant event and at most one withdrawal event (time,
 * text version, source), so the privacy event log (G1.3) can be filled from it row by row.
 */
export const consents = app.table(
  'consents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userIdRef(),
    purpose: text('purpose', { enum: ['health_data', 'ai_nutrition', 'ai_coach'] }).notNull(),
    /** Version of the consent text the user agreed to. */
    consentVersion: text('consent_version').notNull(),
    grantedAt: timestamptz('granted_at').notNull().defaultNow(),
    revokedAt: timestamptz('revoked_at'),
    /** Client the grant came from. Null only for rows written before task 0.13a. */
    grantedSource: text('granted_source', { enum: consentSources }),
    /** Client the withdrawal came from. Null while active, and for a withdrawal the worker made. */
    revokedSource: text('revoked_source', { enum: consentSources }),
    createdAt,
  },
  (t) => [
    check('consents_granted_source_check', sql`${t.grantedSource} in ('web', 'ios')`),
    check('consents_revoked_source_check', sql`${t.revokedSource} in ('web', 'ios')`),
    uniqueIndex('consents_active_purpose_key')
      .on(t.userId, t.purpose)
      .where(sql`${t.revokedAt} is null`),
    check('consents_purpose_check', sql`${t.purpose} in ('health_data', 'ai_nutrition', 'ai_coach')`),
    check('consents_revoked_after_granted_check', sql`${t.revokedAt} is null or ${t.revokedAt} >= ${t.grantedAt}`),
  ],
);

/**
 * A signed-in client. Its auth session is checked on every request. Revocation is one-way, like for consents, and
 * revoked devices stay for the device list.
 */
export const devices = app.table(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userIdRef(),
    kind: text('kind', { enum: ['iphone', 'watch', 'web'] }).notNull(),
    name: text('name'),
    /** Supabase Auth `session_id` claim of the device's session. */
    authSessionId: uuid('auth_session_id').notNull(),
    lastSeenAt: timestamptz('last_seen_at'),
    revokedAt: timestamptz('revoked_at'),
    createdAt,
    updatedAt,
  },
  (t) => [
    index('devices_user_id_idx').on(t.userId),
    uniqueIndex('devices_auth_session_id_key').on(t.authSessionId),
    check('devices_kind_check', sql`${t.kind} in ('iphone', 'watch', 'web')`),
  ],
);

/**
 * A Watch link code (ADR-0005): created by a signed-in iPhone, exchanged once by the Watch for its own session. Only
 * the code's SHA-256 is stored. It expires two minutes after creation (set by the database, not the API) and is
 * consumed by `app.consume_device_link()`; registering the Watch deletes the row.
 */
export const deviceLinks = app.table(
  'device_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userIdRef(),
    /**
     * The Auth session (`session_id` claim) of the iPhone that created the code. The code only redeems while that
     * session still exists at Auth, so a sign-out at Auth also ends codes the API never got to delete.
     */
    authSessionId: uuid('auth_session_id').notNull(),
    /** Lower-case hex SHA-256 of the link code. The code itself is never stored. */
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamptz('expires_at')
      .notNull()
      .default(sql`now() + interval '2 minutes'`),
    consumedAt: timestamptz('consumed_at'),
    createdAt,
  },
  (t) => [
    index('device_links_user_id_idx').on(t.userId),
    uniqueIndex('device_links_code_hash_key').on(t.codeHash),
    index('device_links_expires_at_idx').on(t.expiresAt),
    check('device_links_code_hash_check', sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    check('device_links_expiry_check', sql`${t.expiresAt} <= ${t.createdAt} + interval '10 minutes'`),
  ],
);

/**
 * Deletion log (task 0.13b): one row per account deletion, kept after the account is gone, so no foreign key. The API
 * writes the row when the user asks; from then on the session check refuses the account, and the worker purges it and
 * stamps `completed_at`. A restore replays it by purging every listed user again. The durable privacy event log
 * outside the database replaces it as the source of truth in G1.3.
 */
export const accountDeletions = app.table(
  'account_deletions',
  {
    userId: uuid('user_id').primaryKey(),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
  },
  (t) => [
    index('account_deletions_pending_idx')
      .on(t.requestedAt)
      .where(sql`${t.completedAt} is null`),
    check(
      'account_deletions_completed_after_requested_check',
      sql`${t.completedAt} is null or ${t.completedAt} >= ${t.requestedAt}`,
    ),
  ],
);

/**
 * Data exports (task 0.13c). `POST /v1/me/export` inserts a `pending` row; the worker builds the ZIP (one JSON file per
 * user-owned table plus the user's Storage objects), stores it in the private `exports` bucket at
 * `<user_id>/<id>.zip`, and marks the row `ready` with an expiry, or `failed`. After `expires_at` the worker deletes
 * the object and marks the row `expired`. Rows are history and go only with the account (cascade from `profiles`).
 */
export const dataExports = app.table(
  'data_exports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: userIdRef(),
    status: text('status', { enum: ['pending', 'ready', 'failed', 'expired'] })
      .notNull()
      .default('pending'),
    requestedAt: timestamptz('requested_at').notNull().defaultNow(),
    completedAt: timestamptz('completed_at'),
    expiresAt: timestamptz('expires_at'),
  },
  (t) => [
    index('data_exports_user_id_idx').on(t.userId, t.requestedAt),
    // At most one running export per user: the rate limit of `POST /v1/me/export`.
    uniqueIndex('data_exports_one_pending_key')
      .on(t.userId)
      .where(sql`${t.status} = 'pending'`),
    check('data_exports_status_check', sql`${t.status} in ('pending', 'ready', 'failed', 'expired')`),
    check('data_exports_ready_expires_check', sql`${t.status} <> 'ready' or ${t.expiresAt} is not null`),
  ],
);

/**
 * Sign in with Apple refresh tokens (task 0.14), one per Apple client ID the user signed in with: the iOS bundle ID or
 * the web Services ID. Apple revokes a token only with the client ID it was issued to, so account deletion revokes
 * each row with its own `client_id` (TN3194) before the profile cascade removes it. The token is AES-256-GCM
 * encrypted by the API (`APPLE_TOKEN_ENCRYPTION_KEY`); the database never sees it in clear.
 */
export const appleTokens = app.table(
  'apple_tokens',
  {
    userId: userIdRef(),
    clientId: text('client_id').notNull(),
    refreshTokenCiphertext: text('refresh_token_ciphertext').notNull(),
    createdAt,
    updatedAt,
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] })],
);

/**
 * Health-data purges (issue #212, task G1.3): one row per user whose health data was purged after a withdrawn
 * `health_data` consent. Written only by `app.purge_health_data()`. `purged_before` is the cutoff of the latest
 * purge (rows created before it are gone); `objects_removed_at` is null while the user's Storage objects from before
 * the cutoff still have to be removed (the worker retries). The event itself is in the privacy event log (ADR-0007).
 */
export const healthDataPurges = app.table(
  'health_data_purges',
  {
    userId: userIdRef().primaryKey(),
    purgedBefore: timestamptz('purged_before').notNull(),
    objectsRemovedAt: timestamptz('objects_removed_at'),
  },
  (t) => [
    index('health_data_purges_pending_idx')
      .on(t.userId)
      .where(sql`${t.objectsRemovedAt} is null`),
  ],
);

/**
 * Sessions our API ended itself (ADR-0010 → Ending sessions at Auth): the calling session of a revoke-all. The session
 * check refuses a token of a listed session from the commit on, whatever Auth says. Append-only; the rows go with the
 * account.
 */
export const endedSessions = app.table(
  'ended_sessions',
  {
    /** Supabase Auth `session_id` claim. */
    sessionId: uuid('session_id').primaryKey(),
    userId: userIdRef(),
    endedAt: timestamptz('ended_at').notNull().defaultNow(),
  },
  (t) => [index('ended_sessions_user_id_idx').on(t.userId)],
);

/**
 * Accounts suspended by an operator (ADR-0010 → Account lock, profile creation and account deletion), through the ops
 * command, never the Supabase dashboard. The session check refuses every token of a suspended account. No foreign key,
 * like `account_deletions`.
 */
export const accountSuspensions = app.table('account_suspensions', {
  userId: uuid('user_id').primaryKey(),
  suspendedAt: timestamptz('suspended_at').notNull().defaultNow(),
});

/**
 * The Auth refresh token of a Watch session the API minted (ADR-0010 → Ending sessions at Auth), AES-256-GCM encrypted
 * by the API like Apple tokens. When the device is revoked a trigger stamps `end_requested_at`, and the worker uses
 * the token to end the session at Auth, then deletes the row. Goes with the device.
 */
export const deviceSessionSecrets = app.table(
  'device_session_secrets',
  {
    deviceId: uuid('device_id')
      .primaryKey()
      .references(() => devices.id, { onDelete: 'cascade' }),
    userId: userIdRef(),
    /** The device's Supabase Auth `session_id`, for the Auth revocation mirror. */
    authSessionId: uuid('auth_session_id').notNull(),
    refreshTokenCiphertext: text('refresh_token_ciphertext').notNull(),
    endRequestedAt: timestamptz('end_requested_at'),
    createdAt,
    updatedAt,
  },
  (t) => [
    index('device_session_secrets_user_id_idx').on(t.userId),
    index('device_session_secrets_end_requested_idx')
      .on(t.endRequestedAt)
      .where(sql`${t.endRequestedAt} is not null`),
  ],
);

/**
 * The issued-at cutoff after a restore (ADR-0010 → Restores): the session check refuses access tokens issued before
 * `issued_after`. One row, written only by an operator as enduva_owner; no row means no cutoff.
 */
export const authCutoff = app.table(
  'auth_cutoff',
  {
    singleton: boolean('singleton').primaryKey().default(true),
    issuedAfter: timestamptz('issued_after').notNull(),
  },
  (t) => [check('auth_cutoff_singleton_check', sql`${t.singleton}`)],
);
