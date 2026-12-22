// What a data export contains (task 0.13c): the same user-owned data the account deletion removes (0.13b). Deletion
// takes every table with the cascade from `app.profiles` and every object under `<user_id>/` in every bucket; the
// export reads the tables listed here and the objects under `<user_id>/` in every bucket but `exports`.
//
// A new user-owned table (a `user_id` column, or a foreign key to a user-owned table such as `owner_user_id` or a
// child table) must be added to EXPORTED_TABLES or, with a reason, to NOT_EXPORTED: a test compares both lists with
// the catalog and fails otherwise (test/data-export-inventory.test.ts). One without `user_id` needs an OWNED_ROWS filter.
// Global datasets are nobody's data and never exported: the BLS food catalog (`bls_*`, task 3.1) and the Open Food
// Facts dataset (`off_*`, task 3.2).

/** User-owned tables in `app`, exported with the user's rows only (RLS), one JSON file each. */
export const EXPORTED_TABLES = [
  'profiles',
  'user_settings',
  'entitlements',
  'consents',
  'devices',
  'data_exports',
  'apple_tokens',
  'sync_mutations',
  // Tombstones included: the user's data until the purge (ADR-0004). Full streams are the `activity-streams` objects.
  'activities',
  'activity_streams',
  // Original files are the `activity-files` objects.
  'activity_imports',
  'user_thresholds',
  'activity_load',
  'daily_training_load',
  'vo2max_readings',
  'vo2max_estimates',
  // Body metrics (task 3.3b), tombstones included like activities.
  'body_metrics',
  'privacy_zones',
  'activity_shares',
  'activity_analyses',
  // Strength workout analyses (#520).
  'workout_analyses',
  'ai_usage',
  // An AI quota an admin set for the user (task 5.3); without the admin's ID.
  'ai_quota_overrides',
  // Food recognitions (task 3.8a); a photo still in the `meal-photos` bucket (at most 3 hours) is exported as an object.
  'ai_recognitions',
  // Every version of the overall analysis (#520).
  'overall_analyses',
  // The coach chat (#86): the thread and the changes the coach made, with their cards.
  'coach_messages',
  'coach_changes',
  // Tombstones included, like activities.
  'routine_folders',
  'routines',
  'workouts',
  'workout_exercises',
  'workout_sets',
  'workout_load',
  // Custom exercises only: the global library rows (owner_user_id null) are nobody's data.
  'exercises',
  'exercise_translations',
  // Nutrition diary (task 3.3), tombstones included like activities. Custom foods are the user's own, never a dataset's.
  'custom_foods',
  'diary_entries',
  'water_entries',
  'favourite_foods',
  // Recipes and dishes (task 3.9), tombstones included like activities.
  'recipes',
  'dishes',
  // The nutrition goal (task 3.5); the daily targets are computed per request, not stored.
  'nutrition_goals',
  // Daily active energy from Apple Health (#496): health data, exported in full.
  'daily_active_energy',
  // Medication periods (#488): special-category health data, exported in full.
  'medication_periods',
  // Training plans (task 4.1) with their sessions and completion links.
  'training_plans',
  'planned_sessions',
  // Their weekly adaptations (task 4.5): why and how a week was eased.
  'plan_adaptations',
  // The Hevy connection's state (#293); the key and the webhook token hash are omitted below.
  'hevy_connections',
  // Which Enduva workout, routine and exercise each Hevy workout, routine and exercise template became.
  'hevy_workouts',
  'hevy_routines',
  'hevy_exercises',
] as const;

/**
 * Row filters of exported tables without a `user_id` column, in a worker transaction of the user. RLS alone also
 * shows rows shared with every user (the global exercise library), so these tables are read with their filter.
 */
export const OWNED_ROWS: Readonly<Partial<Record<(typeof EXPORTED_TABLES)[number], string>>> = {
  exercises: 'owner_user_id = app.current_user_id()',
  exercise_translations: 'exercise_id in (select id from app.exercises where owner_user_id = app.current_user_id())',
};

/**
 * Columns left out of a table's export: secrets, even encrypted ones, never go into a ZIP the user may pass around.
 * The row itself (which Apple client the account signed in with, and when) is exported.
 */
export const OMITTED_COLUMNS: Readonly<Partial<Record<(typeof EXPORTED_TABLES)[number], readonly string[]>>> = {
  apple_tokens: ['refresh_token_ciphertext'],
  // Live capability URL tokens never go into an export ZIP; the row still records which activities are shared.
  activity_shares: ['token'],
  hevy_connections: ['api_key_ciphertext', 'webhook_token_hash'],
  // Another person's ID (the admin who set it).
  ai_quota_overrides: ['updated_by'],
};

/** Tables with a `user_id` that aren't exported, and why. */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  account_deletions: 'Deletion log: an account that can still export has no row in it.',
  health_data_purges:
    'Purge marker (issue #212): when health data was last purged after a withdrawn consent, no data about the user.',
  activity_best_efforts:
    'Lookup index of the stream best efforts (#525): the same values are exported in activity_streams.best_efforts.',
  training_load_recompute: 'A pending job marker: the day a recompute starts from, no data about the user.',
  workout_load_backfill: 'A one-off job marker: the user id alone, no data about the user.',
  training_load_rebuild: 'A one-off job marker (#699): the user id alone, no data about the user.',
  sync_state: 'Change-feed counters of the sync protocol: two numbers, no data about the user.',
  device_links: 'Hashes of two-minute Watch link codes (ADR-0005): credentials, no data about the user.',
  ended_sessions: 'IDs of signed-out Auth sessions (ADR-0010): credentials bookkeeping, no data about the user.',
  account_suspensions: 'Operator suspension marker (ADR-0010): an account that can still export has no row in it.',
  device_session_secrets: 'Encrypted refresh tokens of Watch sessions (ADR-0010): credentials, never exported.',
  admin_audit_log:
    'The operator’s record of admin actions (ADR-0012); what they set (quota override, entitlement) is exported in its own table.',
};

/** Private bucket of the export ZIPs: `<user_id>/<export_id>.zip`. Its objects aren't exported again. */
export const EXPORT_BUCKET = 'exports';

/** How long a finished export can be downloaded. */
export const EXPORT_TTL_HOURS = 24;

export const exportObjectPath = (userId: string, exportId: string) => `${userId}/${exportId}.zip`;
