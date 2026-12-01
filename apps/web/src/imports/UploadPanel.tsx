import type { ActivityImport } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ChangeEvent, type DragEvent, useEffect, useId, useRef, useState } from 'react';
import { card, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { runUploadFlow, type TransferStep } from './flow';
import { cancelImport, createImport, type ImportList, submitImport } from './functions';
import {
  importErrorMessage,
  importFormatLabel,
  type ImportUiError,
  isCancelledImport,
  isRetryableImportError,
} from './messages';
import { IMPORT_POLL_MS, importByIdQuery, importsQuery, syncTerminalImportCaches } from './queries';
import { ACCEPT_EXTENSIONS, formatBytes, isImportPending, uploadFileToSignedUrl, upsertImport } from './upload';

type UploadState =
  | { phase: 'ready' }
  | { phase: 'transfer'; step: TransferStep; file: File; loaded: number; total: number }
  | { phase: 'cancelling'; file: File }
  | { phase: 'polling'; importId: string; file: File }
  | { phase: 'done'; item: ActivityImport; file: File }
  | { phase: 'cancelled'; file: File }
  | { phase: 'cancel_failed'; importId: string; code: ImportUiError; file: File; cancelling: boolean }
  | { phase: 'error'; code: ImportUiError; file?: File; retryable: boolean };

function handleSessionError(error: 'signed_out' | 'account_changed'): void {
  if (error === 'signed_out') window.location.assign('/sign-in?redirect=%2Fendurance%2Fupload');
  else window.location.reload();
}

/**
 * Interactive FIT / GPX / TCX upload card following the Stitch "Web · Ausdauer · FIT/GPX/TCX-Upload" states:
 * drop zone → XHR byte progress (cancellable on client & server) → per-ID parse status polling → done/duplicate or
 * error with retry.
 */
export function UploadPanel({
  userId,
  timeZone,
  consentGranted,
}: Readonly<{
  userId: string;
  timeZone: string;
  consentGranted: boolean;
}>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const locale = getLocale();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [state, setState] = useState<UploadState>({ phase: 'ready' });

  // Abort any in-flight upload on unmount so no orphan transfer continues after navigation.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Poll the active import by its own ID (`GET /v1/activity-imports/:id`) so newer imports from other sessions can
  // never displace it from the latest-50 history window.
  const pollingId = state.phase === 'polling' ? state.importId : null;
  const activeImport = useQuery({
    ...importByIdQuery(userId, pollingId ?? '00000000-0000-0000-0000-000000000000'),
    enabled: hydrated && pollingId !== null,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data === undefined) return IMPORT_POLL_MS;
      if (data === null || data === 'account_changed' || data === 'not_found') return false;
      return isImportPending(data) ? IMPORT_POLL_MS : false;
    },
  });

  const activeData = pollingId === null ? undefined : activeImport.data;
  const trackedImport =
    activeData !== undefined && activeData !== null && activeData !== 'account_changed' && activeData !== 'not_found'
      ? activeData
      : undefined;

  useEffect(() => {
    if (activeData === null) handleSessionError('signed_out');
    else if (activeData === 'account_changed') handleSessionError('account_changed');
  }, [activeData]);

  // Derive the effective display state directly from the per-ID query when polling.
  const view: UploadState =
    state.phase === 'polling' && activeData === 'not_found'
      ? { phase: 'error', code: 'unavailable', file: state.file, retryable: true }
      : state.phase === 'polling' && trackedImport?.status === 'done'
        ? { phase: 'done', item: trackedImport, file: state.file }
        : state.phase === 'polling' && trackedImport !== undefined && isCancelledImport(trackedImport)
          ? { phase: 'cancelled', file: state.file }
          : state.phase === 'polling' && trackedImport?.status === 'failed'
            ? {
                phase: 'error',
                code: trackedImport.error ?? 'internal_error',
                file: state.file,
                retryable: isRetryableImportError(trackedImport.error ?? 'internal_error'),
              }
            : state;

  const importsKey = importsQuery(userId).queryKey;

  // Synchronize external query caches when the per-ID query reaches a terminal status.
  const trackedId = trackedImport?.id;
  const trackedStatus = trackedImport?.status;
  useEffect(() => {
    if (trackedId === undefined || trackedImport === undefined) return;
    if (trackedStatus === 'done' || trackedStatus === 'failed') {
      syncTerminalImportCaches(queryClient, userId, trackedImport);
    }
  }, [queryClient, trackedId, trackedImport, trackedStatus, userId]);

  function cacheImport(item: ActivityImport) {
    queryClient.setQueryData<ImportList>(importsKey, (current) =>
      Array.isArray(current) ? upsertImport(current, item) : [item],
    );
  }

  async function startUpload(file: File) {
    if (!consentGranted) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const outcome = await runUploadFlow(file, controller.signal, {
      create: () => createImport({ data: { userId, timeZone } }),
      upload: (url, blob, options) => uploadFileToSignedUrl(url, blob, options),
      submit: (importId) => submitImport({ data: { userId, importId } }),
      cancel: (importId) => cancelImport({ data: { userId, importId } }),
      onStep: (step) => {
        if (abortRef.current !== controller || controller.signal.aborted) return;
        setState({
          phase: 'transfer',
          step,
          file,
          loaded: step === 'submitting' ? file.size : 0,
          total: file.size,
        });
      },
      onProgress: (loaded, total) => {
        if (abortRef.current !== controller || controller.signal.aborted) return;
        setState((prev) =>
          prev.phase === 'transfer' && prev.step === 'uploading' ? { ...prev, loaded, total } : prev,
        );
      },
      onImportUpdate: cacheImport,
      onHistoryInvalidate: () => void queryClient.invalidateQueries({ queryKey: importsKey }),
    });

    if (abortRef.current !== controller) return;
    if (outcome.kind === 'session_error') return handleSessionError(outcome.error);
    if (outcome.kind === 'cancelled') {
      setState({ phase: 'cancelled', file });
      return;
    }
    if (outcome.kind === 'cancel_failed') {
      setState({ phase: 'cancel_failed', importId: outcome.importId, code: outcome.code, file, cancelling: false });
      return;
    }
    if (outcome.kind === 'error') {
      if (outcome.code === 'consent_required')
        void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
      setState({ phase: 'error', code: outcome.code, file, retryable: outcome.retryable });
      return;
    }
    if (outcome.kind === 'done') {
      syncTerminalImportCaches(queryClient, userId, outcome.import);
      setState({ phase: 'done', item: outcome.import, file });
      return;
    }
    queryClient.setQueryData(importByIdQuery(userId, outcome.import.id).queryKey, outcome.import);
    setState({ phase: 'polling', importId: outcome.import.id, file });
  }

  async function retryCancel(importId: string, file: File) {
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ phase: 'cancel_failed', importId, code: 'unavailable', file, cancelling: true });
    const cancelled = await cancelImport({ data: { userId, importId } }).catch(
      () => ({ ok: false, error: 'unavailable' }) as const,
    );
    void queryClient.invalidateQueries({ queryKey: importsKey });
    if (abortRef.current !== controller) return;
    if (cancelled.ok) {
      cacheImport(cancelled.import);
      setState({ phase: 'cancelled', file });
      return;
    }
    if (cancelled.error === 'signed_out' || cancelled.error === 'account_changed') {
      handleSessionError(cancelled.error);
      return;
    }
    const code: ImportUiError = cancelled.error === 'not_found' ? 'unavailable' : cancelled.error;
    setState({ phase: 'cancel_failed', importId, code, file, cancelling: false });
  }

  // Keep the panel in a cancellation-pending state until the flow reports the confirmed server outcome, so the user
  // cannot leave this upload (and lose the same-ID retry) while its import row may still occupy an open slot.
  function cancelTransfer(file: File) {
    setState({ phase: 'cancelling', file });
    abortRef.current?.abort();
  }

  function reset() {
    abortRef.current?.abort();
    abortRef.current = null;
    if (inputRef.current !== null) inputRef.current.value = '';
    setState({ phase: 'ready' });
  }

  function onFileInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file !== undefined) void startUpload(file);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!consentGranted || !hydrated) return;
    event.preventDefault();
    setDragging(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!consentGranted || !hydrated) return;
    const file = event.dataTransfer.files[0];
    if (file !== undefined) void startUpload(file);
  }

  if (view.phase === 'transfer') {
    const percent = view.total > 0 ? Math.min(100, Math.round((view.loaded / view.total) * 100)) : 0;
    const stepText =
      view.step === 'creating'
        ? m.import_creating()
        : view.step === 'uploading'
          ? m.import_uploading()
          : m.import_submitting();
    return (
      <section aria-live="polite" className={`${card} flex flex-col gap-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-primary">
              <Icon name="description" size={20} />
            </span>
            <span className="font-headline text-lead break-all">{view.file.name}</span>
          </div>
          <span className="font-headline text-small font-bold text-primary tabular-nums">
            {m.import_progress_bytes({
              percent: String(percent),
              loaded: formatBytes(view.loaded, locale),
              total: formatBytes(view.total, locale),
            })}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={m.import_progress_label()}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-2.5 w-full overflow-hidden rounded-pill bg-surface-strong"
        >
          <div
            className="h-full rounded-pill bg-primary transition-[width] duration-100"
            style={{ width: `${percent}%` }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-small text-muted">
            {stepText}
          </p>
          {view.step !== 'submitting' && (
            <button type="button" className={secondaryButton} onClick={() => cancelTransfer(view.file)}>
              {m.import_cancel()}
            </button>
          )}
        </div>
      </section>
    );
  }

  if (view.phase === 'cancelling') {
    return (
      <section aria-live="polite" className={`${card} flex flex-col gap-4`}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-primary">
            <Icon name="hourglassTop" size={20} />
          </span>
          <span className="font-headline text-lead break-all">{view.file.name}</span>
        </div>
        <p role="status" className="text-small text-muted">
          {m.import_cancelling()}
        </p>
      </section>
    );
  }

  if (view.phase === 'polling') {
    const title = trackedImport?.status === 'parsing' ? m.import_parsing_title() : m.import_queued_title();
    return (
      <section aria-live="polite" className={`${card} flex flex-col gap-4`}>
        <div className="flex items-center gap-2 text-primary">
          <Icon name="hourglassTop" size={22} />
          <h2 className="text-lead text-text">{title}</h2>
        </div>
        <p className="text-small font-semibold break-all text-muted">{view.file.name}</p>
        <p role="status" className="text-body-md text-muted">
          {m.import_processing_hint()}
        </p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={secondaryButton} onClick={reset}>
            {m.import_upload_another()}
          </button>
        </div>
      </section>
    );
  }

  if (view.phase === 'done') {
    const { duplicate, format } = view.item;
    return (
      <section aria-live="polite" className={`${card} flex flex-col gap-4 border-primary`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-primary">
            <Icon name="checkCircle" size={22} />
            <h2 className="text-lead text-text">{duplicate ? m.import_duplicate_title() : m.import_done_title()}</h2>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-pill bg-surface-muted px-2.5 py-1 text-caption font-semibold text-primary">
            <span aria-hidden="true" className="size-1.5 rounded-pill bg-primary" />
            {importFormatLabel(format)}
          </span>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-border bg-surface-muted p-4">
          <span className="font-headline text-label font-bold break-all">{view.file.name}</span>
          <p role="status" className="text-small text-muted">
            {duplicate ? m.import_duplicate_text() : m.import_done_text()}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to="/endurance" className={primaryButton}>
            {m.import_view_activities()}
          </Link>
          <button type="button" className={secondaryButton} onClick={reset}>
            {m.import_upload_another()}
          </button>
        </div>
      </section>
    );
  }

  if (view.phase === 'cancelled') {
    return (
      <section aria-live="polite" className={`${card} flex flex-col gap-4`}>
        <h2 className="text-lead">{m.import_cancelled_title()}</h2>
        <p role="status" className="text-body-md text-muted">
          {m.import_cancelled_text()}
        </p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={`${primaryButton} gap-2`}
            disabled={!consentGranted}
            onClick={() => void startUpload(view.file)}
          >
            <Icon name="refresh" size={18} />
            {m.import_retry()}
          </button>
          <button type="button" className={secondaryButton} onClick={reset}>
            {m.import_choose_another()}
          </button>
        </div>
      </section>
    );
  }

  if (view.phase === 'cancel_failed') {
    return (
      <section role="alert" className={`${card} flex flex-col gap-4 border-danger`}>
        <div className="flex items-center gap-2 text-danger">
          <Icon name="error" size={22} />
          <h2 className="text-lead">{m.import_cancel_failed_title()}</h2>
        </div>
        <p className="text-small font-semibold break-all text-muted">{view.file.name}</p>
        <p className="text-body-md text-muted">
          {m.import_cancel_failed_text()} {importErrorMessage(view.code)}
        </p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={`${primaryButton} gap-2`}
            disabled={view.cancelling}
            onClick={() => void retryCancel(view.importId, view.file)}
          >
            <Icon name="refresh" size={18} />
            {view.cancelling ? m.import_cancelling() : m.import_retry_cancel()}
          </button>
          <button type="button" className={secondaryButton} onClick={reset}>
            {m.import_choose_another()}
          </button>
        </div>
      </section>
    );
  }

  if (view.phase === 'error') {
    const { code, file, retryable } = view;
    return (
      <section role="alert" className={`${card} flex flex-col gap-4 border-danger`}>
        <div className="flex items-center gap-2 text-danger">
          <Icon name="error" size={22} />
          <h2 className="text-lead">{m.import_error_title()}</h2>
        </div>
        {file !== undefined && <p className="text-small font-semibold break-all text-muted">{file.name}</p>}
        <p className="text-body-md text-muted">{importErrorMessage(code)}</p>
        <div className="flex flex-wrap gap-3">
          {code === 'consent_required' && (
            <Link to="/profile" hash="consent-title" className={primaryButton}>
              {m.endurance_consent_link()}
            </Link>
          )}
          {retryable && file !== undefined && consentGranted && (
            <button type="button" className={`${primaryButton} gap-2`} onClick={() => void startUpload(file)}>
              <Icon name="refresh" size={18} />
              {m.import_retry()}
            </button>
          )}
          <button
            type="button"
            className={retryable && file !== undefined && consentGranted ? secondaryButton : primaryButton}
            onClick={reset}
          >
            {m.import_choose_another()}
          </button>
        </div>
      </section>
    );
  }

  const disabled = !hydrated || !consentGranted;
  return (
    <section className={`${card} flex flex-col gap-4`}>
      <div
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-4 rounded-md border-2 border-dashed p-6 text-center transition-colors sm:p-8 ${
          dragging ? 'border-primary bg-primary-container/20' : 'border-border bg-surface-muted'
        } ${disabled ? 'opacity-60' : ''}`}
      >
        <span className="inline-flex size-12 items-center justify-center rounded-pill bg-surface-strong text-primary">
          <Icon name="uploadFile" size={24} />
        </span>
        <div className="flex flex-col gap-1">
          <h2 className="text-lead">{m.import_drop_title()}</h2>
          <p className="max-w-md text-body-md text-pretty text-muted">{m.import_drop_hint()}</p>
        </div>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          accept={ACCEPT_EXTENSIONS}
          disabled={disabled}
          aria-label={m.import_file_input_label()}
          onChange={onFileInput}
          className="sr-only"
        />
        <button
          type="button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className={`${primaryButton} min-h-11 gap-2`}
        >
          <Icon name="uploadFile" size={18} />
          {m.import_choose_file()}
        </button>
      </div>
    </section>
  );
}
