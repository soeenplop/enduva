import type { ActivityImport } from '@enduva/api-client';
import type { CancelImportResult, CreateImportResult, SubmitImportResult } from './functions';
import { type ImportUiError, isRetryableImportError } from './messages';
import { type SignedUploadOptions, type SignedUploadOutcome, validateImportFile } from './upload';

export type TransferStep = 'creating' | 'uploading' | 'submitting';

export type UploadFlowOutcome =
  | { kind: 'polling'; import: ActivityImport }
  | { kind: 'done'; import: ActivityImport }
  | { kind: 'cancelled' }
  | { kind: 'cancel_failed'; importId: string; code: ImportUiError }
  | { kind: 'session_error'; error: 'signed_out' | 'account_changed' }
  | { kind: 'error'; code: ImportUiError; retryable: boolean };

export interface UploadFlowDeps<TFile extends Blob & { readonly name: string; readonly size: number }> {
  readonly create: () => Promise<CreateImportResult>;
  readonly upload: (url: string, file: TFile, options: SignedUploadOptions) => Promise<SignedUploadOutcome>;
  readonly submit: (importId: string) => Promise<SubmitImportResult>;
  readonly cancel: (importId: string) => Promise<CancelImportResult>;
  readonly onStep: (step: TransferStep) => void;
  readonly onProgress: (loaded: number, total: number) => void;
  readonly onImportUpdate: (item: ActivityImport) => void;
  readonly onHistoryInvalidate: () => void;
}

type ServerCancelResult =
  | { ok: true }
  | { ok: false; sessionError: 'signed_out' | 'account_changed' }
  | { ok: false; importId: string; code: ImportUiError };

/**
 * Runs one file upload (`create` → signed `PUT` → `submit`), cancelling the server-side `awaiting_upload` row
 * whenever the user aborts or the transfer fails, so the 20-open-import slot is released immediately and history never
 * stalls on "Awaiting upload". An abort while `create` is in flight waits for it to settle, so the outcome always
 * reflects the confirmed server state (`cancelled`, or `cancel_failed` with the import ID to retry).
 */
export async function runUploadFlow<TFile extends Blob & { readonly name: string; readonly size: number }>(
  file: TFile,
  signal: AbortSignal,
  deps: UploadFlowDeps<TFile>,
): Promise<UploadFlowOutcome> {
  const check = validateImportFile(file);
  if (!check.ok) return { kind: 'error', code: check.error, retryable: false };

  const cancelOnServer = async (importId: string): Promise<ServerCancelResult> => {
    const cancelled = await deps.cancel(importId).catch(() => ({ ok: false, error: 'unavailable' }) as const);
    deps.onHistoryInvalidate();
    if (cancelled.ok) {
      deps.onImportUpdate(cancelled.import);
      return { ok: true };
    }
    if (cancelled.error === 'signed_out' || cancelled.error === 'account_changed') {
      return { ok: false, sessionError: cancelled.error };
    }
    const code: ImportUiError = cancelled.error === 'not_found' ? 'unavailable' : cancelled.error;
    return { ok: false, importId, code };
  };

  const toCancelOutcome = (result: ServerCancelResult): UploadFlowOutcome => {
    if (result.ok) return { kind: 'cancelled' };
    if ('sessionError' in result) return { kind: 'session_error', error: result.sessionError };
    return { kind: 'cancel_failed', importId: result.importId, code: result.code };
  };

  deps.onStep('creating');
  const created = await deps.create().catch(() => ({ ok: false, error: 'unavailable' }) as const);
  if (signal.aborted) {
    if (created.ok) return toCancelOutcome(await cancelOnServer(created.import.id));
    return { kind: 'cancelled' };
  }
  if (!created.ok) {
    if (created.error === 'signed_out' || created.error === 'account_changed')
      return { kind: 'session_error', error: created.error };
    return { kind: 'error', code: created.error, retryable: isRetryableImportError(created.error) };
  }
  if (file.size > created.upload.maxBytes) {
    const result = await cancelOnServer(created.import.id);
    if (!result.ok && 'sessionError' in result) return { kind: 'session_error', error: result.sessionError };
    return { kind: 'error', code: 'too_large', retryable: false };
  }

  deps.onImportUpdate(created.import);
  deps.onStep('uploading');
  const uploaded = await deps.upload(created.upload.url, file, { signal, onProgress: deps.onProgress });
  if (!uploaded.ok) {
    const cancelResult = await cancelOnServer(created.import.id);
    if (uploaded.error === 'cancelled' || signal.aborted) return toCancelOutcome(cancelResult);
    if (!cancelResult.ok && 'sessionError' in cancelResult) {
      return { kind: 'session_error', error: cancelResult.sessionError };
    }
    return { kind: 'error', code: uploaded.error, retryable: isRetryableImportError(uploaded.error) };
  }
  if (signal.aborted) {
    return toCancelOutcome(await cancelOnServer(created.import.id));
  }

  deps.onStep('submitting');
  const submitted = await deps.submit(created.import.id).catch(() => ({ ok: false, error: 'unavailable' }) as const);
  if (!submitted.ok) {
    if (submitted.error === 'signed_out' || submitted.error === 'account_changed')
      return { kind: 'session_error', error: submitted.error };
    const code: ImportUiError = submitted.error === 'not_found' ? 'unavailable' : submitted.error;
    return { kind: 'error', code, retryable: isRetryableImportError(code) };
  }

  deps.onImportUpdate(submitted.import);
  if (submitted.import.status === 'done') return { kind: 'done', import: submitted.import };
  if (submitted.import.status === 'failed') {
    const code = submitted.import.error ?? 'internal_error';
    return { kind: 'error', code, retryable: isRetryableImportError(code) };
  }
  return { kind: 'polling', import: submitted.import };
}
