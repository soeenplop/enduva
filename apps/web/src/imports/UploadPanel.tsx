import type { ActivityImport } from '@enduva/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ChangeEvent, type DragEvent, useEffect, useId, useRef, useState } from 'react';
import { card, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { createImport, type ImportList, submitImport } from './functions';
import { importErrorMessage, importFormatLabel, type ImportUiError, isRetryableImportError } from './messages';
import { importsQuery } from './queries';
import {
  ACCEPT_EXTENSIONS,
  formatBytes,
  isImportPending,
  uploadFileToSignedUrl,
  upsertImport,
  validateImportFile,
} from './upload';

type UploadState =
  | { phase: 'ready' }
  | { phase: 'transfer'; step: 'creating' | 'uploading' | 'submitting'; file: File; loaded: number; total: number }
  | { phase: 'polling'; importId: string; file: File }
  | { phase: 'done'; item: ActivityImport; file: File }
  | { phase: 'cancelled'; file: File }
  | { phase: 'error'; code: ImportUiError; file?: File; retryable: boolean };

/**
 * Interactive FIT / GPX / TCX upload card following the Stitch "Web · Ausdauer · FIT/GPX/TCX-Upload" states:
 * drop zone → XHR byte progress (cancellable) → parse status polling → done/duplicate or error with retry.
 */
export function UploadPanel({
  userId,
  timeZone,
  consentGranted,
  imports,
  onPollingChange,
}: Readonly<{
  userId: string;
  timeZone: string;
  consentGranted: boolean;
  imports: readonly ActivityImport[];
  onPollingChange: (polling: boolean) => void;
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

  // Derive the effective display state from the polled imports list when waiting for the worker to finish parsing.
  const trackedImport = state.phase === 'polling' ? imports.find((item) => item.id === state.importId) : undefined;
  const view: UploadState =
    state.phase === 'polling' && trackedImport?.status === 'done'
      ? { phase: 'done', item: trackedImport, file: state.file }
      : state.phase === 'polling' && trackedImport?.status === 'failed'
        ? {
            phase: 'error',
            code: trackedImport.error ?? 'internal_error',
            file: state.file,
            retryable: isRetryableImportError(trackedImport.error ?? 'internal_error'),
          }
        : state;

  const isPolling = view.phase === 'polling' && (trackedImport === undefined || isImportPending(trackedImport));
  useEffect(() => {
    onPollingChange(isPolling);
  }, [isPolling, onPollingChange]);

  // Synchronize external query caches when a tracked import reaches a terminal status.
  const trackedId = trackedImport?.id;
  const trackedStatus = trackedImport?.status;
  const trackedError = trackedImport?.error;
  useEffect(() => {
    if (trackedId === undefined) return;
    if (trackedStatus === 'done') {
      void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
    } else if (trackedStatus === 'failed' && trackedError === 'consent_required') {
      void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
    }
  }, [queryClient, trackedError, trackedId, trackedStatus, userId]);

  const importsKey = importsQuery(userId).queryKey;

  function cacheImport(item: ActivityImport) {
    queryClient.setQueryData<ImportList>(importsKey, (current) =>
      Array.isArray(current) ? upsertImport(current, item) : [item],
    );
  }

  function handleSessionError(error: 'signed_out' | 'account_changed'): void {
    if (error === 'signed_out') window.location.assign('/sign-in?redirect=%2Fendurance%2Fupload');
    else window.location.reload();
  }

  async function startUpload(file: File) {
    if (!consentGranted) return;
    const check = validateImportFile(file);
    if (!check.ok) {
      setState({ phase: 'error', code: check.error, file, retryable: false });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setState({ phase: 'transfer', step: 'creating', file, loaded: 0, total: file.size });
    const created = await createImport({ data: { userId, timeZone } }).catch(
      () => ({ ok: false, error: 'unavailable' }) as const,
    );
    if (abortRef.current !== controller) return;
    if (controller.signal.aborted) {
      setState({ phase: 'cancelled', file });
      return;
    }
    if (!created.ok) {
      if (created.error === 'signed_out' || created.error === 'account_changed')
        return handleSessionError(created.error);
      if (created.error === 'consent_required')
        void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
      setState({
        phase: 'error',
        code: created.error,
        file,
        retryable: isRetryableImportError(created.error),
      });
      return;
    }
    if (file.size > created.upload.maxBytes) {
      setState({ phase: 'error', code: 'too_large', file, retryable: false });
      return;
    }

    cacheImport(created.import);
    setState({ phase: 'transfer', step: 'uploading', file, loaded: 0, total: file.size });

    const uploaded = await uploadFileToSignedUrl(created.upload.url, file, {
      signal: controller.signal,
      onProgress: (loaded, total) => {
        if (abortRef.current !== controller) return;
        setState((prev) =>
          prev.phase === 'transfer' && prev.step === 'uploading' ? { ...prev, loaded, total } : prev,
        );
      },
    });
    if (abortRef.current !== controller) return;
    if (!uploaded.ok) {
      if (uploaded.error === 'cancelled') {
        setState({ phase: 'cancelled', file });
        return;
      }
      setState({
        phase: 'error',
        code: uploaded.error,
        file,
        retryable: isRetryableImportError(uploaded.error),
      });
      return;
    }
    if (controller.signal.aborted) {
      setState({ phase: 'cancelled', file });
      return;
    }

    setState({ phase: 'transfer', step: 'submitting', file, loaded: file.size, total: file.size });
    const submitted = await submitImport({ data: { userId, importId: created.import.id } }).catch(
      () => ({ ok: false, error: 'unavailable' }) as const,
    );
    if (abortRef.current !== controller) return;
    if (!submitted.ok) {
      if (submitted.error === 'signed_out' || submitted.error === 'account_changed')
        return handleSessionError(submitted.error);
      if (submitted.error === 'consent_required')
        void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
      const code: ImportUiError = submitted.error === 'not_found' ? 'unavailable' : submitted.error;
      setState({ phase: 'error', code, file, retryable: isRetryableImportError(code) });
      return;
    }

    cacheImport(submitted.import);
    if (submitted.import.status === 'done') {
      void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
      setState({ phase: 'done', item: submitted.import, file });
    } else if (submitted.import.status === 'failed') {
      const code = submitted.import.error ?? 'internal_error';
      if (code === 'consent_required') void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
      setState({ phase: 'error', code, file, retryable: isRetryableImportError(code) });
    } else {
      setState({ phase: 'polling', importId: submitted.import.id, file });
    }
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
            <button type="button" className={secondaryButton} onClick={() => abortRef.current?.abort()}>
              {m.import_cancel()}
            </button>
          )}
        </div>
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
