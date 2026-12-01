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
  'upload_missing',
  'internal_error',
] as const;
export const ActivityImportError = z.enum(activityImportErrors).meta({ id: 'ActivityImportError' });
export type ActivityImportError = z.output<typeof ActivityImportError>;
