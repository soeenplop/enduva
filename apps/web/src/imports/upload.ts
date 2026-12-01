import type { ActivityImport } from '@enduva/api-client';
import { ACTIVITY_IMPORT_MAX_BYTES } from '@enduva/contracts';

/** File extensions the upload UI accepts (the worker sniffs the real format from the bytes). */
export const ALLOWED_EXTENSIONS = ['.fit', '.gpx', '.tcx'] as const;
export const ACCEPT_EXTENSIONS = ALLOWED_EXTENSIONS.join(',');

export type FileValidationError = 'unsupported_type' | 'empty_file' | 'too_large';

export type FileValidationResult = { ok: true } | { ok: false; error: FileValidationError };

/** Client-side preflight check matching the backend's format and size limits. */
export function validateImportFile(
  file: Readonly<{ name: string; size: number }>,
  maxBytes = ACTIVITY_IMPORT_MAX_BYTES,
): FileValidationResult {
  const lower = file.name.trim().toLowerCase();
  if (!ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext))) return { ok: false, error: 'unsupported_type' };
  if (file.size <= 0) return { ok: false, error: 'empty_file' };
  if (file.size > maxBytes) return { ok: false, error: 'too_large' };
  return { ok: true };
}

const KIB = 1024;
const MIB = 1024 * 1024;

/** Human-readable byte size in the page's locale (`41 KB`, `2.4 MB` / `2,4 MB`). */
export function formatBytes(bytes: number, locale: string): string {
  const value = Math.max(0, bytes);
  if (value >= MIB) {
    const formatted = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
      value / MIB,
    );
    return `${formatted} MB`;
  }
  if (value >= KIB) {
    const formatted = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.round(value / KIB));
    return `${formatted} KB`;
  }
  return `${new Intl.NumberFormat(locale).format(Math.round(value))} B`;
}

/** Whether the backend is still processing an import (needs polling). */
export const isImportPending = (item: Pick<ActivityImport, 'status'>): boolean =>
  item.status === 'queued' || item.status === 'parsing';

/** Updates an existing import in `items` or prepends it if new, capped at the API's 50-item window. */
export function upsertImport(items: readonly ActivityImport[], next: ActivityImport): ActivityImport[] {
  const index = items.findIndex((item) => item.id === next.id);
  if (index === -1) return [next, ...items].slice(0, 50);
  return items.map((item, i) => (i === index ? next : item));
}

export type SignedUploadOutcome = { ok: true } | { ok: false; error: 'too_large' | 'upload_failed' | 'cancelled' };

export interface SignedUploadOptions {
  readonly onProgress?: (loaded: number, total: number) => void;
  readonly signal?: AbortSignal;
}

/**
 * PUTs raw file bytes directly to the single-use signed Storage URL via `XMLHttpRequest` so the browser reports
 * real byte upload progress and supports immediate cancellation (`signal.abort()`). Sends no cookies or auth headers.
 */
export function uploadFileToSignedUrl(
  url: string,
  file: Blob,
  { onProgress, signal }: SignedUploadOptions = {},
): Promise<SignedUploadOutcome> {
  if (signal?.aborted) return Promise.resolve({ ok: false, error: 'cancelled' });
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (outcome: SignedUploadOutcome) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', url);
    xhr.withCredentials = false;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');

    xhr.upload.addEventListener('progress', (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : file.size;
      const loaded = total > 0 ? Math.min(event.loaded, total) : event.loaded;
      onProgress?.(loaded, total);
    });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(file.size, file.size);
        finish({ ok: true });
      } else if (xhr.status === 413) {
        finish({ ok: false, error: 'too_large' });
      } else {
        finish({ ok: false, error: 'upload_failed' });
      }
    });
    xhr.addEventListener('error', () => finish({ ok: false, error: 'upload_failed' }));
    xhr.addEventListener('timeout', () => finish({ ok: false, error: 'upload_failed' }));
    xhr.addEventListener('abort', () => finish({ ok: false, error: 'cancelled' }));

    xhr.send(file);
  });
}
