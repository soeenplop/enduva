import type { ActivityImport } from '@enduva/api-client';
import type { CancelImportResult, CreateImportResult, SubmitImportResult } from './functions';
import { type ImportUiError, isRetryableImportError } from './messages';
import { type SignedUploadOptions, type SignedUploadOutcome, validateImportFile } from './upload';

export type TransferStep = 'creating' | 'uploading' | 'submitting';

export type UploadFlowOutcome =
  | { kind: 'polling'; import: ActivityImport }
  | { kind: 'done'; import: ActivityImport }
  | { kind: 'cancelled' }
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
  readonly onSessionError?: (error: 'signed_out' | 'account_changed') => void;
  /** Invoked with the background cancel promise when `create` completes after cancellation (useful for tests). */
  readonly onDeferredCancel?: (promise: Promise<void>) => void;
}

/**
 * Runs one file upload (`create` → signed `PUT` → `submit`), cancelling the server-side `awaiting_upload` row
 * whenever the user aborts (including if `create` resolves after abort) or the transfer fails, so the 20-open-import
 * slot is released immediately and history never stalls on "Awaiting upload".
 */
export async function runUploadFlow<TFile extends Blob & { readonly name: string; readonly size: number }>(
  file: TFile,
  signal: AbortSignal,
  deps: UploadFlowDeps<TFile>,
): Promise<UploadFlowOutcome> {
  const check = validateImportFile(file);
  if (!check.ok) return { kind: 'error', code: check.error, retryable: false };

  const cancelOnServer = async (importId: string): Promise<void> => {
    const cancelled = await deps.cancel(importId).catch(() => ({ ok: false, error: 'unavailable' }) as const);
    if (cancelled.ok) {
      deps.onImportUpdate(cancelled.import);
    } else if (cancelled.error === 'signed_out' || cancelled.error === 'account_changed') {
      deps.onSessionError?.(cancelled.error);
    }
    deps.onHistoryInvalidate();
  };

  deps.onStep('creating');
  const createPromise = deps.create().catch(() => ({ ok: false, error: 'unavailable' }) as const);
  const created = await raceAbort(createPromise, signal);
  if (created === 'aborted') {
    // Let the in-flight create settle in the background and cancel its import row as soon as we have its ID.
    const deferred = createPromise.then((res) => (res.ok ? cancelOnServer(res.import.id) : undefined));
    deps.onDeferredCancel?.(deferred);
    return { kind: 'cancelled' };
  }
  if (signal.aborted) {
    if (created.ok) await cancelOnServer(created.import.id);
    return { kind: 'cancelled' };
  }
  if (!created.ok) {
    if (created.error === 'signed_out' || created.error === 'account_changed')
      return { kind: 'session_error', error: created.error };
    return { kind: 'error', code: created.error, retryable: isRetryableImportError(created.error) };
  }
  if (file.size > created.upload.maxBytes) {
    await cancelOnServer(created.import.id);
    return { kind: 'error', code: 'too_large', retryable: false };
  }

  deps.onImportUpdate(created.import);
  deps.onStep('uploading');
  const uploaded = await deps.upload(created.upload.url, file, { signal, onProgress: deps.onProgress });
  if (!uploaded.ok) {
    await cancelOnServer(created.import.id);
    if (uploaded.error === 'cancelled' || signal.aborted) return { kind: 'cancelled' };
    return { kind: 'error', code: uploaded.error, retryable: isRetryableImportError(uploaded.error) };
  }
  if (signal.aborted) {
    await cancelOnServer(created.import.id);
    return { kind: 'cancelled' };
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

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | 'aborted'> {
  if (signal.aborted) return Promise.resolve('aborted');
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve('aborted');
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then((value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    });
  });
}
