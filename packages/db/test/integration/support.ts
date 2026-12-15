import { sql, type SQL } from 'drizzle-orm';
import { inject } from 'vitest';

import {
  createDatabase,
  withUserTx,
  withWorkerTx,
  type Database,
  type Transaction,
  type VerifiedClaims,
} from '../../src/index.js';

// Seeded by supabase/seed.sql. A and B have rows in every account table.
export const USER_A = '0000000a-0000-4000-8000-00000000000a';
export const USER_B = '0000000b-0000-4000-8000-00000000000b';
/** An auth user without a profile: the API may create one for them. */
export const USER_C = '0000000c-0000-4000-8000-00000000000c';
/** A profile without settings: the API may create them. */
export const USER_D = '0000000d-0000-4000-8000-00000000000d';
export const PASSWORDS: Readonly<Record<string, string>> = {
  [USER_A]: 'enduva-local-a',
  [USER_B]: 'enduva-local-b',
};
export const EMAILS: Readonly<Record<string, string>> = {
  [USER_A]: 'athlete.a@example.com',
  [USER_B]: 'athlete.b@example.com',
};

export type RuntimeRole = 'enduva_api' | 'enduva_worker';

// Ports from supabase/config.toml ([db].port, [db.pooler].port). `pooler-dev` is the tenant the CLI registers in
// its local Supavisor, which expects `<role>.<tenant>` as the user name, like the hosted pooler.
const DB_PORT = 54322;
const POOLER_PORT = 54329;
const POOLER_TENANT = 'pooler-dev';

export type Route = 'pooler' | 'direct';

/** Connection URL of a local login role, through Supavisor (transaction mode) or straight to Postgres. */
export function localUrl(user: string, password: string, route: Route): string {
  const { dbHost } = inject('supabase');
  const name = route === 'pooler' ? `${user}.${POOLER_TENANT}` : user;
  const port = route === 'pooler' ? POOLER_PORT : DB_PORT;
  return `postgresql://${encodeURIComponent(name)}:${encodeURIComponent(password)}@${dbHost}:${port}/postgres`;
}

export const apiUrl = (route: Route) => localUrl('enduva_api_login', 'enduva-local-api', route);
export const workerUrl = (route: Route) => localUrl('enduva_worker_login', 'enduva-local-worker', route);
/** The CLI's local superuser-like migration role, for catalog checks only. */
export const adminUrl = () => localUrl('postgres', 'postgres', 'direct');

export const ROUTES: readonly Route[] = ['pooler', 'direct'];

export function openDatabase(connectionString: string): Database {
  return createDatabase({ connectionString, max: 2, applicationName: 'enduva-db-tests' });
}

export const claimsFor = (sub: string): VerifiedClaims => ({ sub, role: 'authenticated' });

export type OpenTx = (fn: (tx: Transaction) => Promise<never>) => Promise<unknown>;
/** Runs `fn` in a transaction opened with some identity. */
export type TxRunner = <T>(fn: (tx: Transaction) => Promise<T>) => Promise<T>;

export interface Actor {
  readonly role: RuntimeRole;
  readonly login: string;
  readonly url: (route: Route) => string;
  /** Opens a transaction acting for `userId`, the way production code does. */
  readonly open: (db: Database, userId: string) => TxRunner;
}

export const ACTORS: readonly Actor[] = [
  {
    role: 'enduva_api',
    login: 'enduva_api_login',
    url: apiUrl,
    open: (db, userId) => (fn) => withUserTx(db, claimsFor(userId), fn),
  },
  {
    role: 'enduva_worker',
    login: 'enduva_worker_login',
    url: workerUrl,
    open: (db, userId) => (fn) => withWorkerTx(db, userId, fn),
  },
];

/**
 * Opens a transaction as `role` with whatever `request.jwt.claims` the test wants, including none (`undefined`) or
 * claims without `sub`, which withUserTx/withWorkerTx would refuse. For fail-closed checks only.
 */
export const rawIdentityTx =
  (db: Database, role: RuntimeRole, claims: Readonly<Record<string, unknown>> | undefined): TxRunner =>
  (fn) =>
    db.transaction(async (tx) => {
      if (claims !== undefined) {
        await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify(claims)}, true)`);
      }
      await tx.execute(sql`select set_config('role', ${role}, true)`);
      return fn(tx);
    });

/** What a runtime role may do on an account table (supabase/migrations/…_account_security.sql). */
export interface Access {
  /** May read the user's rows; defaults to true. */
  readonly select?: boolean;
  /** May insert a row (with the columns of `TableCase.newRow`). */
  readonly insert: boolean;
  /** A no-op SET over columns the role may update, or undefined if it may update none. */
  readonly set: string | undefined;
  /** `'expired'`: allowed, but a restrictive policy limits it to rows past the retention window (none seeded). */
  readonly delete: boolean | 'expired';
}

export interface TableCase {
  readonly name:
    | 'activities'
    | 'activity_shares'
    | 'activity_streams'
    | 'activity_best_efforts'
    | 'activity_imports'
    | 'privacy_zones'
    | 'user_thresholds'
    | 'activity_load'
    | 'daily_training_load'
    | 'training_load_recompute'
    | 'vo2max_readings'
    | 'vo2max_estimates'
    | 'body_metrics'
    | 'routine_folders'
    | 'routines'
    | 'workouts'
    | 'workout_exercises'
    | 'workout_sets'
    | 'custom_foods'
    | 'diary_entries'
    | 'water_entries'
    | 'favourite_foods'
    | 'recipes'
    | 'dishes'
    | 'profiles'
    | 'user_settings'
    | 'nutrition_goals'
    | 'medication_periods'
    | 'daily_active_energy'
    | 'training_plans'
    | 'planned_sessions'
    | 'entitlements'
    | 'consents'
    | 'device_links'
    | 'devices'
    | 'ended_sessions'
    | 'data_exports'
    | 'apple_tokens'
    | 'sync_state'
    | 'sync_mutations';
  /** Column list and VALUES of a new row for `userId` that violates no constraint. */
  readonly newRow: (userId: string) => SQL;
  /**
   * A user for whom `newRow` is valid. One-to-one tables (keyed by user_id) need a user without the row: C has no
   * profile, D has no settings. Other tables take any user with a profile.
   */
  readonly freshUser: string | undefined;
  /** How many rows each of A and B has in the seed; 1 unless set. */
  readonly seeded?: number;
  readonly access: Readonly<Record<RuntimeRole, Access>>;
}

const NO_UPDATE_OR_DELETE = { set: undefined, delete: false } as const;
const NO_ACCESS = { select: false, insert: false, ...NO_UPDATE_OR_DELETE } as const;

/** A seeded activity of each full user that has no stream row yet (supabase/seed.sql). */
const STREAMLESS_ACTIVITY: Readonly<Record<string, string>> = {
  [USER_A]: '0000000a-0000-4000-8000-0000000000a5',
  [USER_B]: '0000000b-0000-4000-8000-0000000000b5',
};

/** The seeded activity of each full user that has a stream row (supabase/seed.sql). */
const SEEDED_STREAM: Readonly<Record<string, string>> = {
  [USER_A]: '0000000a-0000-4000-8000-0000000000a4',
  [USER_B]: '0000000b-0000-4000-8000-0000000000b4',
};

/** The seeded workout and its exercise of each full user (supabase/seed.sql). */
const SEEDED_WORKOUT: Readonly<Record<string, readonly [workout: string, exercise: string]>> = {
  [USER_A]: ['0000000a-0000-4000-8000-0000000000aa', '0000000a-0000-4000-8000-0000000000ab'],
  [USER_B]: ['0000000b-0000-4000-8000-0000000000ba', '0000000b-0000-4000-8000-0000000000bb'],
};

/** The seeded training plan of each full user (supabase/seed.sql). */
const SEEDED_PLAN: Readonly<Record<string, string>> = {
  [USER_A]: '0000000a-0000-4000-8000-0000000000d1',
  [USER_B]: '0000000b-0000-4000-8000-0000000000d1',
};

/** A synced table (ADR-0004), written by the sync push; the worker only purges expired tombstones. */
const SYNCED_ACCESS = {
  enduva_api: { insert: true, set: 'sort_order = sort_order', delete: false },
  enduva_worker: { insert: false, set: undefined, delete: 'expired' },
} as const;

/** A synced workout table: the Hevy import (#293) also writes it from the worker, creating rows and tombstoning them. */
const IMPORTED_ACCESS = {
  ...SYNCED_ACCESS,
  enduva_worker: { insert: true, set: 'deleted_at = deleted_at', delete: 'expired' },
} as const;

export const TABLE_CASES: readonly TableCase[] = [
  {
    name: 'profiles',
    newRow: (userId) => sql`(user_id, display_name) values (${userId}, 'New')`,
    freshUser: USER_C,
    access: {
      enduva_api: { insert: true, set: 'display_name = display_name', delete: false },
      enduva_worker: { insert: false, set: 'display_name = display_name', delete: true },
    },
  },
  {
    name: 'user_settings',
    newRow: (userId) => sql`(user_id, theme) values (${userId}, 'dark')`,
    freshUser: USER_D,
    access: {
      enduva_api: { insert: true, set: 'theme = theme', delete: false },
      enduva_worker: { insert: false, set: 'theme = theme', delete: false },
    },
  },
  {
    // Nutrition goal (task 3.5): one row per user, written by the API; the worker reads it for the data export.
    name: 'nutrition_goals',
    newRow: (userId) =>
      sql`(user_id, goal, pace_kg_per_week, activity_source, activity_level) values (${userId}, 'gain', 0.25, 'measure', 'active')`,
    freshUser: USER_D,
    access: {
      enduva_api: { insert: true, set: 'goal = goal', delete: true },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // Daily active energy (#496): written by the API with the health_data consent, never deleted on its own; the
    // worker reads it for the export.
    name: 'daily_active_energy',
    newRow: (userId) => sql`(user_id, day, kcal) values (${userId}, '2026-12-01', 500)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'kcal = kcal', delete: false },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // Medication periods (#488): written by the API with the health_data consent; the worker reads them for the export.
    name: 'medication_periods',
    newRow: (userId) =>
      sql`(user_id, substance, start_date, dose_amount, dose_unit, frequency, effect) values (${userId}, 'semaglutide', '2026-12-01', 0.25, 'mg', 'weekly', 'none')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'dose_amount = dose_amount', delete: true },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // Training plans (task 4.1): written by the API; the worker reads them for the export.
    name: 'training_plans',
    newRow: (userId) =>
      sql`(user_id, name, focus, source, start_date, end_date) values (${userId}, 'New plan', 'endurance', 'manual', '2026-12-01', '2026-12-28')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'name = name', delete: true },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // Planned sessions (task 4.1): written by the API; the worker reads them for the export and links or unlinks
    // completions in its jobs (file import, Hevy sync).
    name: 'planned_sessions',
    newRow: (userId) =>
      sql`(user_id, plan_id, date, kind, sport) values (${userId}, ${SEEDED_PLAN[userId] ?? null}, '2026-11-04', 'endurance', 'ride')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'title = title', delete: true },
      enduva_worker: { insert: false, set: 'status = status', delete: false },
    },
  },
  {
    name: 'entitlements',
    newRow: (userId) => sql`(user_id, tier, source) values (${userId}, 'premium', 'manual')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: false, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: true, set: 'tier = tier', delete: false },
    },
  },
  {
    name: 'consents',
    newRow: (userId) => sql`(user_id, purpose, consent_version) values (${userId}, 'ai_coach', 'test')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'revoked_at = revoked_at', delete: false },
      enduva_worker: { insert: false, set: 'revoked_at = revoked_at', delete: false },
    },
  },
  {
    name: 'devices',
    newRow: (userId) => sql`(user_id, kind, auth_session_id) values (${userId}, 'web', gen_random_uuid())`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'name = name', delete: false },
      enduva_worker: { insert: false, set: 'last_seen_at = last_seen_at', delete: false },
    },
  },
  {
    // Only app.consume_device_link() marks a code used; the API deletes used and replaced codes (ADR-0005).
    // Not exported and never read by any worker job (account deletion cascades from profiles as table owner).
    name: 'device_links',
    newRow: (userId) =>
      sql`(user_id, auth_session_id, code_hash)
          values (${userId}, gen_random_uuid(), encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: undefined, delete: true },
      enduva_worker: NO_ACCESS,
    },
  },
  {
    // The calling session of a revoke-all, and sessions re-applied from the Auth revocation mirror (ADR-0010).
    // Append-only; rows go with the profile cascade.
    name: 'ended_sessions',
    newRow: (userId) => sql`(session_id, user_id) values (gen_random_uuid(), ${userId})`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: true, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // A new row is `pending`; the seeded rows aren't, so the one-pending-per-user index never gets in the way.
    name: 'data_exports',
    newRow: (userId) => sql`(user_id) values (${userId})`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: false, set: 'status = status', delete: false },
    },
  },
  {
    name: 'apple_tokens',
    newRow: (userId) =>
      sql`(user_id, client_id, refresh_token_ciphertext) values (${userId}, gen_random_uuid()::text, 'ciphertext')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'refresh_token_ciphertext = refresh_token_ciphertext', delete: false },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    // Only app.sync_begin() writes the sequence; the worker raises the purge mark. D has a profile and no feed yet.
    name: 'sync_state',
    newRow: (userId) => sql`(user_id, last_seq) values (${userId}, 1)`,
    freshUser: USER_D,
    access: {
      enduva_api: { insert: false, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: false, set: 'purged_seq = purged_seq', delete: false },
    },
  },
  {
    // The worker may delete expired log rows only; the seeded ones are recent, so its own delete touches none.
    name: 'sync_mutations',
    newRow: (userId) =>
      sql`(user_id, mutation_id, entity_id, op, status, reason) values (${userId}, gen_random_uuid(), gen_random_uuid(), 'delete', 'rejected', 'unknown_entity')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: true, set: undefined, delete: 'expired' },
    },
  },
  {
    // A synced table (ADR-0004): the stamp trigger refuses another user's row before row-level security does.
    name: 'activities',
    newRow: (userId) =>
      sql`(id, user_id, sport, started_at, time_zone, duration_s, source) values (gen_random_uuid(), ${userId}, 'run', now(), 'Europe/Berlin', 60, 'manual')`,
    freshUser: undefined,
    seeded: 2,
    access: {
      enduva_api: { insert: true, set: 'title = title', delete: false },
      enduva_worker: { insert: true, set: 'deleted_at = deleted_at', delete: 'expired' },
    },
  },
  {
    name: 'activity_streams',
    newRow: (userId) =>
      sql`(activity_id, user_id, sample_count, duration_s, channels, preview) values (${STREAMLESS_ACTIVITY[userId] ?? null}, ${userId}, 1, 0, '{}', '{}')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'preview = preview', delete: false },
      enduva_worker: { insert: true, set: 'preview = preview', delete: false },
    },
  },
  {
    // Written by the stream triggers as the writing role (#525); the seeded stream has one 1 km effort.
    name: 'activity_best_efforts',
    newRow: (userId) =>
      sql`(activity_id, user_id, sport, distance_m, elapsed_s) values (${SEEDED_STREAM[userId] ?? null}, ${userId}, 'run', 5000, 1500)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'sport = sport', delete: true },
      enduva_worker: { insert: true, set: undefined, delete: true },
    },
  },
  {
    // The API creates an import, submits it through app.submit_activity_import() and cancels it on a consent
    // withdrawal; the worker records the outcome.
    name: 'activity_imports',
    newRow: (userId) => sql`(user_id, time_zone) values (${userId}, 'Europe/Berlin')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'status = status', delete: false },
      enduva_worker: { insert: false, set: 'status = status', delete: true },
    },
  },
  {
    // The API writes the user's overrides, the worker its estimates (`auto`, seeded too): a restrictive policy keeps
    // each to its source, so the worker can't insert this `user` row.
    name: 'user_thresholds',
    newRow: (userId) => sql`(user_id, source, valid_from, lthr) values (${userId}, 'user', '2026-06-01', 160)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'lthr = lthr', delete: true },
      enduva_worker: { insert: false, set: 'hr_max = hr_max', delete: false },
    },
  },
  {
    name: 'activity_load',
    newRow: (userId) =>
      sql`(activity_id, user_id, activity_version, thresholds_version) values (${STREAMLESS_ACTIVITY[userId] ?? null}, ${userId}, 1, '[]')`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'load_value = load_value', delete: false },
      enduva_worker: { insert: true, set: 'load_value = load_value', delete: false },
    },
  },
  {
    // Written only by the recompute job; the API reads it.
    name: 'daily_training_load',
    newRow: (userId) => sql`(user_id, date, load, ctl, atl, tsb) values (${userId}, '2026-06-01', 0, 0, 0, 0)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: false, ...NO_UPDATE_OR_DELETE },
      enduva_worker: { insert: true, set: 'ctl = ctl', delete: false },
    },
  },
  {
    // Requested wherever a load changes; the worker removes a request it has worked.
    name: 'training_load_recompute',
    newRow: (userId) => sql`(user_id, from_date) values (${userId}, '2026-06-01')`,
    freshUser: USER_D,
    access: {
      enduva_api: { insert: true, set: 'from_date = from_date', delete: false },
      enduva_worker: { insert: true, set: 'from_date = from_date', delete: true },
    },
  },
  {
    // A synced table (ADR-0004), written by the sync push; the worker only purges expired tombstones.
    name: 'vo2max_readings',
    newRow: (userId) =>
      sql`(id, user_id, measured_at, time_zone, value, source, external_id) values (gen_random_uuid(), ${userId}, now(), 'Europe/Berlin', 50, 'apple_health', gen_random_uuid()::text)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'value = value', delete: false },
      enduva_worker: { insert: false, set: undefined, delete: 'expired' },
    },
  },
  {
    // Body metrics (task 3.3b): a synced table like the VO2max readings.
    name: 'body_metrics',
    newRow: (userId) =>
      sql`(id, user_id, kind, value, measured_at, time_zone, source) values (gen_random_uuid(), ${userId}, 'weight', 80, now(), 'Europe/Berlin', 'manual')`,
    freshUser: undefined,
    seeded: 2,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'value = value' } },
  },
  {
    // Written with the activity's load (API, import and recompute worker), removed when no estimate applies.
    name: 'vo2max_estimates',
    newRow: (userId) =>
      sql`(activity_id, user_id, value, method, activity_version) values (${STREAMLESS_ACTIVITY[userId] ?? null}, ${userId}, 50, 'acsm_hrr', 1)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'value = value', delete: true },
      enduva_worker: { insert: true, set: 'value = value', delete: true },
    },
  },
  // Strength (task 2.2): synced tables. A child row names a parent of the same user (composite foreign keys).
  {
    name: 'routine_folders',
    newRow: (userId) => sql`(id, user_id, name) values (gen_random_uuid(), ${userId}, 'Folder')`,
    freshUser: undefined,
    access: SYNCED_ACCESS,
  },
  {
    name: 'routines',
    newRow: (userId) => sql`(id, user_id, name) values (gen_random_uuid(), ${userId}, 'Routine')`,
    freshUser: undefined,
    access: SYNCED_ACCESS,
  },
  {
    name: 'workouts',
    newRow: (userId) =>
      sql`(id, user_id, title, started_at, time_zone, source, recording_mode, healthkit_save_owner) values (gen_random_uuid(), ${userId}, 'Workout', now(), 'Europe/Berlin', 'web', 'none', 'none')`,
    freshUser: undefined,
    access: { ...IMPORTED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'title = title' } },
  },
  {
    name: 'workout_exercises',
    newRow: (userId) =>
      sql`(id, user_id, workout_id, exercise_id, sort_order) values (gen_random_uuid(), ${userId}, ${SEEDED_WORKOUT[userId]?.[0] ?? null}, gen_random_uuid(), 1)`,
    freshUser: undefined,
    access: IMPORTED_ACCESS,
  },
  {
    name: 'workout_sets',
    newRow: (userId) =>
      sql`(id, user_id, workout_exercise_id, sort_order, kind) values (gen_random_uuid(), ${userId}, ${SEEDED_WORKOUT[userId]?.[1] ?? null}, 1, 'normal')`,
    freshUser: undefined,
    access: IMPORTED_ACCESS,
  },
  // Nutrition diary (task 3.3): synced tables; custom foods are private like the rest.
  {
    name: 'custom_foods',
    newRow: (userId) =>
      sql`(id, user_id, name, basis, nutrients, origin) values (gen_random_uuid(), ${userId}, 'Food', 'g', '{}', 'manual')`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'name = name' } },
  },
  {
    name: 'diary_entries',
    newRow: (userId) =>
      sql`(id, user_id, date, meal, nutrients, source) values (gen_random_uuid(), ${userId}, '2026-11-03', 'snack', '{}', 'manual')`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'meal = meal' } },
  },
  {
    name: 'water_entries',
    newRow: (userId) => sql`(id, user_id, date, amount_ml) values (gen_random_uuid(), ${userId}, '2026-11-03', 250)`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'amount_ml = amount_ml' } },
  },
  {
    name: 'favourite_foods',
    newRow: (userId) =>
      sql`(id, user_id, food_source, food_ref, name) values (gen_random_uuid(), ${userId}, 'bls', 'B100000', 'Food')`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'name = name' } },
  },
  // Recipes and dishes (task 3.9): synced tables, private like the rest.
  {
    name: 'recipes',
    newRow: (userId) => sql`(id, user_id, name, ingredients) values (gen_random_uuid(), ${userId}, 'Recipe', '[]')`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'name = name' } },
  },
  {
    name: 'dishes',
    newRow: (userId) =>
      sql`(id, user_id, name, ingredients, cooked_on) values (gen_random_uuid(), ${userId}, 'Dish', '[]', '2026-11-03')`,
    freshUser: undefined,
    access: { ...SYNCED_ACCESS, enduva_api: { ...SYNCED_ACCESS.enduva_api, set: 'name = name' } },
  },
  {
    name: 'privacy_zones',
    newRow: (userId) =>
      sql`(user_id, label, center_lat, center_lng, radius_m) values (${userId}, 'Work', 52.5, 13.4, 250)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'label = label', delete: true },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
  {
    name: 'activity_shares',
    newRow: (userId) =>
      sql`(activity_id, user_id, token, include_route, include_heart_rate)
          values (${STREAMLESS_ACTIVITY[userId] ?? null}, ${userId}, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), false, false)`,
    freshUser: undefined,
    access: {
      enduva_api: { insert: true, set: 'include_route = include_route', delete: true },
      enduva_worker: { insert: false, ...NO_UPDATE_OR_DELETE },
    },
  },
];

/** `app.<table>` as an identifier. */
export const tableSql = (name: TableCase['name']) => sql.raw(`app.${name}`);

/** SQLSTATE of a Postgres error, also when Drizzle wraps it. */
export function pgCode(error: unknown): string | undefined {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if ('code' in current && typeof current.code === 'string') return current.code;
  }
  return undefined;
}

export type Outcome = { readonly rows: number } | { readonly denied: true };

/**
 * Runs a statement and reports how many rows it returned or touched, or that Postgres denied it with
 * `insufficient_privilege` (42501: missing grant or row-level security violation). Any other error fails the test,
 * so a broken statement never passes as "blocked".
 */
export async function attempt(run: () => Promise<number>): Promise<Outcome> {
  try {
    return { rows: await run() };
  } catch (error) {
    if (pgCode(error) === '42501') return { denied: true };
    throw error;
  }
}

/** True if a cross-tenant attempt leaked nothing: no rows, or denied. */
export const isBlocked = (outcome: Outcome) => 'denied' in outcome || outcome.rows === 0;

class Rollback extends Error {
  constructor(readonly value: unknown) {
    super('test rollback');
  }
}

/** Runs `fn` in a transaction opened by `open` (e.g. withUserTx) and rolls it back, so the seed stays intact. */
export async function rolledBack<T>(open: OpenTx, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  try {
    await open(async (tx) => {
      throw new Rollback(await fn(tx));
    });
  } catch (error) {
    if (error instanceof Rollback) return error.value as T;
    throw error;
  }
  throw new Error('The transaction was not rolled back');
}
