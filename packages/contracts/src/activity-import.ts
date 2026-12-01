import * as z from 'zod';

// Activity file import (task 1.4a): a FIT, GPX or TCX file becomes an activity with its stream.

export const activityImportFormats = ['fit', 'gpx', 'tcx'] as const;
export const ActivityImportFormat = z.enum(activityImportFormats).meta({ id: 'ActivityImportFormat' });
export type ActivityImportFormat = z.output<typeof ActivityImportFormat>;

/** Largest file accepted: a 24 h activity at 1 Hz is about 5 MiB as FIT and 15 MiB as GPX with extensions. */
export const ACTIVITY_IMPORT_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Why an import failed. Safe to show and log: none carries file content.
 *
 * - `invalid_file`: not a well-formed file of its format (bad header or checksum, malformed XML, a DOCTYPE).
 * - `no_activity`: well-formed, but without a recorded activity (no timed samples, e.g. a course or a route).
 * - `unsupported_sport`: an activity of a sport Enduva doesn't track.
 * - `multiple_sessions`: a multisport FIT file (e.g. a triathlon) with a session per leg; not imported yet.
 * - `too_large`: over the size, sample or lap limits.
 * - `timeout`: parsing took longer than allowed.
 * - `deleted_duplicate`: the same activity was imported before and has since been deleted.
 * - `consent_required`: the health-data consent was withdrawn before the file was processed.
 * - `cancelled`: the upload was cancelled by the user before it was submitted.
 * - `upload_missing`: the file never arrived in Storage.
 * - `internal_error`: anything else; retried before it is reported.
 */
export const activityImportErrors = [
  'invalid_file',
  'no_activity',
  'unsupported_sport',
  'multiple_sessions',
  'too_large',
  'timeout',
  'deleted_duplicate',
  'consent_required',
  'cancelled',
  'upload_missing',
  'internal_error',
] as const;
export const ActivityImportError = z.enum(activityImportErrors).meta({ id: 'ActivityImportError' });
export type ActivityImportError = z.output<typeof ActivityImportError>;

// REST (`/v1/activity-imports`). Flow: create an import (a signed upload URL), PUT the file to that URL, submit the
// import, then poll its status until it is `done` or `failed` (ADR-0003 → File import).

export const activityImportStatuses = ['awaiting_upload', 'queued', 'parsing', 'done', 'failed'] as const;
export const ActivityImportStatus = z.enum(activityImportStatuses).meta({ id: 'ActivityImportStatus' });

/** At most this many imports of a user may be unfinished (not `done` or `failed`) at once. */
export const ACTIVITY_IMPORT_MAX_OPEN = 20;

export const ActivityImportCreate = z
  .strictObject({
    timeZone: z.string().min(1).max(64).meta({
      description: 'IANA time zone of the activity, usually the device’s; files carry an offset at most',
      example: 'Europe/Berlin',
    }),
  })
  .meta({ id: 'ActivityImportCreate' });
export type ActivityImportCreate = z.output<typeof ActivityImportCreate>;

export const ActivityImport = z
  .object({
    id: z.uuid(),
    status: ActivityImportStatus,
    // Inline enums: a nullable `$ref` renders as `anyOf`, which the Swift generator drops.
    format: z.enum(activityImportFormats).nullable().meta({ description: 'Sniffed from the content once parsed' }),
    error: z.enum(activityImportErrors).nullable().meta({ description: 'Why it failed; set exactly when `failed`' }),
    activityId: z.uuid().nullable().meta({ description: 'The created activity, or the one the file duplicates' }),
    duplicate: z.boolean().meta({ description: 'The file was imported before: `activityId` names that activity' }),
    createdAt: z.iso.datetime({ offset: true }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: 'ActivityImport' });
export type ActivityImport = z.output<typeof ActivityImport>;

export const ActivityImportUpload = z
  .object({
    import: ActivityImport,
    upload: z
      .object({
        url: z.url().meta({ description: 'Send the file with `PUT` to this URL, as the raw body. Single use' }),
        maxBytes: z.int().meta({ description: 'Largest file Storage accepts' }),
      })
      .meta({ description: 'Short-lived signed upload URL for this import’s file only' }),
  })
  .meta({ id: 'ActivityImportUpload' });
export type ActivityImportUpload = z.output<typeof ActivityImportUpload>;

export const ActivityImportList = z
  .object({ items: z.array(ActivityImport).meta({ description: 'The latest 50, newest first' }) })
  .meta({ id: 'ActivityImportList' });
export type ActivityImportList = z.output<typeof ActivityImportList>;
