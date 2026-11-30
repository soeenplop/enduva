// What a data export contains (task 0.13c): the same user-owned data the account deletion removes (0.13b). Deletion
// takes every table with the cascade from `app.profiles` and every object under `<user_id>/` in every bucket; the
// export reads the tables listed here and the objects under `<user_id>/` in every bucket but `exports`.
//
// A new table with a `user_id` must be added to EXPORTED_TABLES or, with a reason, to NOT_EXPORTED: a test compares
// both lists with the catalog and fails otherwise (test/data-export-inventory.test.ts).

/** User-owned tables in `app`, exported with the user's rows only (RLS), one JSON file each. */
export const EXPORTED_TABLES = [
  'profiles',
  'user_settings',
  'entitlements',
  'consents',
  'devices',
  'data_exports',
] as const;

/** Tables with a `user_id` that aren't exported, and why. */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  account_deletions: 'Deletion log: an account that can still export has no row in it.',
};

/** Private bucket of the export ZIPs: `<user_id>/<export_id>.zip`. Its objects aren't exported again. */
export const EXPORT_BUCKET = 'exports';

/** How long a finished export can be downloaded. */
export const EXPORT_TTL_HOURS = 24;

export const exportObjectPath = (userId: string, exportId: string) => `${userId}/${exportId}.zip`;
