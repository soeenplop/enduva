import type { ActivityImport } from '@enduva/api-client';
import type { ActivityImportError } from '@enduva/contracts';
import { m } from '../paraglide/messages.js';
import type { FileValidationError } from './upload';

export type ImportUiError =
  | ActivityImportError
  | FileValidationError
  | 'upload_failed'
  | 'rate_limited'
  | 'unavailable';

const errorMessages: Record<ImportUiError, () => string> = {
  unsupported_type: m.import_error_unsupported_type,
  empty_file: m.import_error_empty_file,
  too_large: m.import_error_too_large,
  upload_failed: m.import_error_upload_failed,
  consent_required: m.import_error_consent_required,
  cancelled: m.import_error_cancelled,
  rate_limited: m.import_error_rate_limited,
  unavailable: m.import_error_unavailable,
  invalid_file: m.import_error_invalid_file,
  no_activity: m.import_error_no_activity,
  unsupported_sport: m.import_error_unsupported_sport,
  multiple_sessions: m.import_error_multiple_sessions,
  timeout: m.import_error_timeout,
  deleted_duplicate: m.import_error_deleted_duplicate,
  upload_missing: m.import_error_upload_missing,
  internal_error: m.import_error_internal_error,
};

export const importErrorMessage = (code: ImportUiError): string => errorMessages[code]();

/** Whether `item` is a user-cancelled upload (`status = 'failed', error = 'cancelled'`). */
export const isCancelledImport = (item: Pick<ActivityImport, 'status' | 'error'>): boolean =>
  item.status === 'failed' && item.error === 'cancelled';

/** Whether re-uploading the exact same file makes sense after `code`. */
export function isRetryableImportError(code: ImportUiError): boolean {
  return (
    code === 'upload_failed' ||
    code === 'rate_limited' ||
    code === 'unavailable' ||
    code === 'timeout' ||
    code === 'upload_missing' ||
    code === 'internal_error'
  );
}

/** Label for an import's current status (distinguishing duplicates and user cancellations). */
export function importStatusLabel(item: Pick<ActivityImport, 'status' | 'duplicate' | 'error'>): string {
  if (item.status === 'done') return item.duplicate ? m.import_status_duplicate() : m.import_status_done();
  if (isCancelledImport(item)) return m.import_status_cancelled();
  const labels = {
    awaiting_upload: m.import_status_awaiting_upload,
    queued: m.import_status_queued,
    parsing: m.import_status_parsing,
    failed: m.import_status_failed,
  } as const;
  return labels[item.status]();
}

/** Uppercase format badge (`FIT`, `GPX`, `TCX`) once the worker sniffed the file, or a generic label before. */
export function importFormatLabel(format: ActivityImport['format']): string {
  if (format === null) return m.import_format_unknown();
  return format.toUpperCase();
}
