import type { ActivityImport } from '@enduva/api-client';
import { ACTIVITY_IMPORT_MAX_BYTES, activityImportErrors, activityImportStatuses } from '@enduva/contracts';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveConsentGate } from '../src/imports/consent';
import { type DeferredCancelFailure, runUploadFlow, type UploadFlowDeps } from '../src/imports/flow';
import type { CreateImportResult } from '../src/imports/functions';
import {
  importErrorMessage,
  importFormatLabel,
  importStatusLabel,
  isCancelledImport,
  isRetryableImportError,
} from '../src/imports/messages';
import { syncTerminalImportCaches } from '../src/imports/queries';
import {
  formatBytes,
  isImportPending,
  uploadFileToSignedUrl,
  upsertImport,
  validateImportFile,
} from '../src/imports/upload';

const makeImport = (overrides: Partial<ActivityImport> = {}): ActivityImport => ({
  id: crypto.randomUUID(),
  status: 'queued',
  format: null,
  error: null,
  activityId: null,
  duplicate: false,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  ...overrides,
});

const makeFile = (name = 'run.fit', bytes = 1024) =>
  Object.assign(new Blob([new Uint8Array(bytes)]), { name }) as Blob & { readonly name: string; readonly size: number };

describe('validateImportFile', () => {
  it.each(['run.fit', 'RIDE.FIT', 'trail.gpx', 'track.TCX'])('accepts %s within the size limit', (name) => {
    expect(validateImportFile({ name, size: 1024 })).toEqual({ ok: true });
    expect(validateImportFile({ name, size: ACTIVITY_IMPORT_MAX_BYTES })).toEqual({ ok: true });
  });

  it.each(['notes.txt', 'activity.fit.zip', 'no-extension', ''])('rejects unsupported extension %j', (name) => {
    expect(validateImportFile({ name, size: 1024 })).toEqual({ ok: false, error: 'unsupported_type' });
  });

  it('rejects empty and oversized files', () => {
    expect(validateImportFile({ name: 'empty.fit', size: 0 })).toEqual({ ok: false, error: 'empty_file' });
    expect(validateImportFile({ name: 'huge.gpx', size: ACTIVITY_IMPORT_MAX_BYTES + 1 })).toEqual({
      ok: false,
      error: 'too_large',
    });
    expect(validateImportFile({ name: 'small.tcx', size: 101 }, 100)).toEqual({ ok: false, error: 'too_large' });
  });
});

describe('formatBytes', () => {
  it('formats bytes, KB and MB in en and de', () => {
    expect(formatBytes(0, 'en')).toBe('0 B');
    expect(formatBytes(512, 'de')).toBe('512 B');
    expect(formatBytes(41 * 1024, 'en')).toBe('41 KB');
    expect(formatBytes(2.4 * 1024 * 1024, 'en')).toBe('2.4 MB');
    expect(formatBytes(2.4 * 1024 * 1024, 'de')).toBe('2,4 MB');
    expect(formatBytes(ACTIVITY_IMPORT_MAX_BYTES, 'en')).toBe('16.0 MB');
  });
});

describe('import list helpers', () => {
  it('detects pending statuses', () => {
    expect(isImportPending({ status: 'queued' })).toBe(true);
    expect(isImportPending({ status: 'parsing' })).toBe(true);
    expect(isImportPending({ status: 'awaiting_upload' })).toBe(false);
    expect(isImportPending({ status: 'done' })).toBe(false);
    expect(isImportPending({ status: 'failed' })).toBe(false);
  });

  it('upserts imports by id and caps at 50', () => {
    const first = makeImport({ status: 'awaiting_upload' });
    const updated = { ...first, status: 'queued' as const };
    const second = makeImport({ status: 'done' });
    expect(upsertImport([first], updated)).toEqual([updated]);
    expect(upsertImport([first], second)).toEqual([second, first]);
    const fifty = Array.from({ length: 50 }, () => makeImport());
    const result = upsertImport(fifty, second);
    expect(result).toHaveLength(50);
    expect(result[0]).toBe(second);
  });
});

describe('resolveConsentGate', () => {
  it('only grants when a successful consent read confirms health_data is granted', () => {
    expect(resolveConsentGate({ data: undefined, isError: false })).toBe('loading');
    expect(resolveConsentGate({ data: null, isError: false })).toBe('loading');
    expect(resolveConsentGate({ data: 'account_changed', isError: false })).toBe('loading');
    expect(resolveConsentGate({ data: undefined, isError: true })).toBe('error');
    expect(
      resolveConsentGate({
        data: [{ purpose: 'health_data', granted: false, consentVersion: null, grantedAt: null, currentVersion: 'v1' }],
        isError: false,
      }),
    ).toBe('denied');
    expect(
      resolveConsentGate({
        data: [
          {
            purpose: 'health_data',
            granted: true,
            consentVersion: 'v1',
            grantedAt: '2026-12-01T00:00:00Z',
            currentVersion: 'v1',
          },
        ],
        isError: false,
      }),
    ).toBe('granted');
    // A failed refetch must win over stale cached grant data so controls disable and show retry.
    expect(
      resolveConsentGate({
        data: [
          {
            purpose: 'health_data',
            granted: true,
            consentVersion: 'v1',
            grantedAt: '2026-12-01T00:00:00Z',
            currentVersion: 'v1',
          },
        ],
        isError: true,
      }),
    ).toBe('error');
  });
});

describe('syncTerminalImportCaches', () => {
  it('invalidates fresh cached activities queries immediately when an import completes', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
    const userId = 'user-1';
    const activitiesKey = ['activities', userId, 'pages', {}] as const;
    qc.setQueryData(activitiesKey, { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] });
    const queryBefore = qc.getQueryCache().find({ queryKey: activitiesKey });
    expect(queryBefore?.state.isInvalidated).toBe(false);
    expect(queryBefore?.isStaleByTime(60_000)).toBe(false);

    // Failed import should not invalidate activities.
    syncTerminalImportCaches(qc, userId, makeImport({ status: 'failed', error: 'invalid_file' }));
    expect(qc.getQueryCache().find({ queryKey: activitiesKey })?.state.isInvalidated).toBe(false);

    // Completed import must mark the cached activities query invalidated immediately (before any remount).
    syncTerminalImportCaches(qc, userId, makeImport({ status: 'done', format: 'fit' }));
    expect(qc.getQueryCache().find({ queryKey: activitiesKey })?.state.isInvalidated).toBe(true);
    qc.clear();
  });
});

describe('import messages', () => {
  it('maps every contract error code and status to a non-empty string', () => {
    for (const code of activityImportErrors) expect(importErrorMessage(code).trim()).not.toBe('');
    for (const status of activityImportStatuses)
      expect(importStatusLabel({ status, duplicate: false, error: null }).trim()).not.toBe('');
    expect(importStatusLabel({ status: 'done', duplicate: true, error: null })).not.toBe(
      importStatusLabel({ status: 'done', duplicate: false, error: null }),
    );
    expect(isCancelledImport({ status: 'failed', error: 'cancelled' })).toBe(true);
    expect(isCancelledImport({ status: 'failed', error: 'invalid_file' })).toBe(false);
    expect(importStatusLabel({ status: 'failed', duplicate: false, error: 'cancelled' })).not.toBe(
      importStatusLabel({ status: 'failed', duplicate: false, error: 'invalid_file' }),
    );
    expect(importFormatLabel('fit')).toBe('FIT');
    expect(importFormatLabel('gpx')).toBe('GPX');
    expect(importFormatLabel('tcx')).toBe('TCX');
    expect(importFormatLabel(null).trim()).not.toBe('');
  });

  it('marks only transient failures as retryable', () => {
    expect(isRetryableImportError('upload_failed')).toBe(true);
    expect(isRetryableImportError('timeout')).toBe(true);
    expect(isRetryableImportError('invalid_file')).toBe(false);
    expect(isRetryableImportError('consent_required')).toBe(false);
    expect(isRetryableImportError('too_large')).toBe(false);
    expect(isRetryableImportError('cancelled')).toBe(false);
  });
});

describe('runUploadFlow cancellation and lifecycle', () => {
  it('cancels on the server and updates history when aborted mid-upload', async () => {
    const created = makeImport({ status: 'awaiting_upload' });
    const cancelled = { ...created, status: 'failed' as const, error: 'cancelled' as const };
    const controller = new AbortController();
    const updates: ActivityImport[] = [];
    const invalidate = vi.fn();
    const submit = vi.fn();
    const cancel = vi.fn(async () => ({ ok: true as const, import: cancelled }));

    const deps: UploadFlowDeps<ReturnType<typeof makeFile>> = {
      create: async () => ({
        ok: true,
        import: created,
        upload: { url: 'https://storage.example/upload', maxBytes: ACTIVITY_IMPORT_MAX_BYTES },
      }),
      upload: (_url, _file, { signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve({ ok: false, error: 'cancelled' }), { once: true });
          controller.abort();
        }),
      submit,
      cancel,
      onStep: vi.fn(),
      onProgress: vi.fn(),
      onImportUpdate: (item) => updates.push(item),
      onHistoryInvalidate: invalidate,
    };

    const outcome = await runUploadFlow(makeFile(), controller.signal, deps);
    expect(outcome).toEqual({ kind: 'cancelled' });
    expect(cancel).toHaveBeenCalledWith(created.id);
    expect(submit).not.toHaveBeenCalled();
    expect(updates).toEqual([created, cancelled]);
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it('cancels the server import if create resolves after the user already cancelled', async () => {
    const created = makeImport({ status: 'awaiting_upload' });
    const cancelled = { ...created, status: 'failed' as const, error: 'cancelled' as const };
    const controller = new AbortController();
    let resolveCreate!: (result: CreateImportResult) => void;
    let deferredCleanup: Promise<void> | undefined;
    const updates: ActivityImport[] = [];
    const invalidate = vi.fn();
    const upload = vi.fn();
    const submit = vi.fn();
    const cancel = vi.fn(async () => ({ ok: true as const, import: cancelled }));

    const pending = runUploadFlow(makeFile(), controller.signal, {
      create: () =>
        new Promise<CreateImportResult>((resolve) => {
          resolveCreate = resolve;
        }),
      upload,
      submit,
      cancel,
      onStep: vi.fn(),
      onProgress: vi.fn(),
      onImportUpdate: (item) => updates.push(item),
      onHistoryInvalidate: invalidate,
      onDeferredCancel: (promise) => {
        deferredCleanup = promise;
      },
    });

    // User cancels while POST /v1/activity-imports is still in flight.
    controller.abort();
    expect(await pending).toEqual({ kind: 'cancelled' });
    expect(upload).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();

    // The server's create response arrives after cancellation: it must be cancelled immediately.
    resolveCreate({
      ok: true,
      import: created,
      upload: { url: 'https://storage.example/upload', maxBytes: ACTIVITY_IMPORT_MAX_BYTES },
    });
    await deferredCleanup;
    expect(cancel).toHaveBeenCalledWith(created.id);
    expect(upload).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    expect(updates).toEqual([cancelled]);
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it('cancels the server import if the Storage upload fails so no open slot leaks', async () => {
    const created = makeImport({ status: 'awaiting_upload' });
    const cancelled = { ...created, status: 'failed' as const, error: 'cancelled' as const };
    const cancel = vi.fn(async () => ({ ok: true as const, import: cancelled }));
    const submit = vi.fn();

    const outcome = await runUploadFlow(makeFile(), new AbortController().signal, {
      create: async () => ({
        ok: true,
        import: created,
        upload: { url: 'https://storage.example/upload', maxBytes: ACTIVITY_IMPORT_MAX_BYTES },
      }),
      upload: async () => ({ ok: false, error: 'upload_failed' }),
      submit,
      cancel,
      onStep: vi.fn(),
      onProgress: vi.fn(),
      onImportUpdate: vi.fn(),
      onHistoryInvalidate: vi.fn(),
    });

    expect(outcome).toEqual({ kind: 'error', code: 'upload_failed', retryable: true });
    expect(cancel).toHaveBeenCalledWith(created.id);
    expect(submit).not.toHaveBeenCalled();
  });

  it('surfaces cancel_failed with the import ID when server cancellation fails mid-upload', async () => {
    const created = makeImport({ status: 'awaiting_upload' });
    const controller = new AbortController();
    const cancel = vi.fn(async () => ({ ok: false as const, error: 'rate_limited' as const }));

    const outcome = await runUploadFlow(makeFile(), controller.signal, {
      create: async () => ({
        ok: true,
        import: created,
        upload: { url: 'https://storage.example/upload', maxBytes: ACTIVITY_IMPORT_MAX_BYTES },
      }),
      upload: (_url, _file, { signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () => resolve({ ok: false, error: 'cancelled' }), { once: true });
          controller.abort();
        }),
      submit: vi.fn(),
      cancel,
      onStep: vi.fn(),
      onProgress: vi.fn(),
      onImportUpdate: vi.fn(),
      onHistoryInvalidate: vi.fn(),
    });

    expect(outcome).toEqual({ kind: 'cancel_failed', importId: created.id, code: 'rate_limited' });
    expect(cancel).toHaveBeenCalledWith(created.id);
  });

  it('reports deferred cancel failure when create resolves after abort and server cancel fails', async () => {
    const created = makeImport({ status: 'awaiting_upload' });
    const controller = new AbortController();
    let resolveCreate!: (result: CreateImportResult) => void;
    let deferredCleanup: Promise<void> | undefined;
    const deferredFailures: DeferredCancelFailure[] = [];

    const pending = runUploadFlow(makeFile(), controller.signal, {
      create: () =>
        new Promise<CreateImportResult>((resolve) => {
          resolveCreate = resolve;
        }),
      upload: vi.fn(),
      submit: vi.fn(),
      cancel: async () => ({ ok: false, error: 'unavailable' }),
      onStep: vi.fn(),
      onProgress: vi.fn(),
      onImportUpdate: vi.fn(),
      onHistoryInvalidate: vi.fn(),
      onDeferredCancelFailed: (failure) => deferredFailures.push(failure),
      onDeferredCancel: (promise) => {
        deferredCleanup = promise;
      },
    });

    controller.abort();
    expect(await pending).toEqual({ kind: 'cancelled' });

    resolveCreate({
      ok: true,
      import: created,
      upload: { url: 'https://storage.example/upload', maxBytes: ACTIVITY_IMPORT_MAX_BYTES },
    });
    await deferredCleanup;
    expect(deferredFailures).toEqual([{ importId: created.id, code: 'unavailable' }]);
  });
});

describe('uploadFileToSignedUrl', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubXhr(behavior: (xhr: MockXhr) => void) {
    class MockXhr {
      status = 0;
      withCredentials = false;
      method = '';
      url = '';
      headers: Record<string, string> = {};
      aborted = false;
      private listeners = new Map<string, ((event: unknown) => void)[]>();
      private uploadListeners = new Map<string, ((event: unknown) => void)[]>();
      upload = {
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          this.uploadListeners.set(type, [...(this.uploadListeners.get(type) ?? []), fn]);
        },
      };
      addEventListener(type: string, fn: (event: unknown) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
      }
      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(name: string, value: string) {
        this.headers[name] = value;
      }
      emit(type: string, event: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(event);
      }
      emitUpload(type: string, event: unknown = {}) {
        for (const fn of this.uploadListeners.get(type) ?? []) fn(event);
      }
      abort() {
        this.aborted = true;
        this.emit('abort');
      }
      send() {
        behavior(this);
      }
    }
    vi.stubGlobal('XMLHttpRequest', MockXhr);
    return MockXhr;
  }

  type MockXhr = InstanceType<ReturnType<typeof stubXhr>>;

  it('reports byte progress and succeeds on 200', async () => {
    const progress: [number, number][] = [];
    stubXhr((xhr) => {
      expect(xhr.method).toBe('PUT');
      expect(xhr.withCredentials).toBe(false);
      expect(xhr.headers['Content-Type']).toBe('application/octet-stream');
      xhr.emitUpload('progress', { lengthComputable: true, loaded: 50, total: 100 });
      xhr.status = 200;
      xhr.emit('load');
    });
    const blob = new Blob([new Uint8Array(100)]);
    const result = await uploadFileToSignedUrl('https://storage.example/upload', blob, {
      onProgress: (loaded, total) => progress.push([loaded, total]),
    });
    expect(result).toEqual({ ok: true });
    expect(progress).toEqual([
      [50, 100],
      [100, 100],
    ]);
  });

  it('maps 413 to too_large and other failures to upload_failed', async () => {
    stubXhr((xhr) => {
      xhr.status = 413;
      xhr.emit('load');
    });
    expect(await uploadFileToSignedUrl('https://storage.example/upload', new Blob(['x']))).toEqual({
      ok: false,
      error: 'too_large',
    });

    stubXhr((xhr) => xhr.emit('error'));
    expect(await uploadFileToSignedUrl('https://storage.example/upload', new Blob(['x']))).toEqual({
      ok: false,
      error: 'upload_failed',
    });
  });

  it('aborts an in-flight or pre-aborted upload cleanly', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    expect(
      await uploadFileToSignedUrl('https://storage.example/upload', new Blob(['x']), { signal: preAborted.signal }),
    ).toEqual({ ok: false, error: 'cancelled' });

    const controller = new AbortController();
    let active: MockXhr | undefined;
    stubXhr((xhr) => {
      active = xhr;
    });
    const pending = uploadFileToSignedUrl('https://storage.example/upload', new Blob(['x']), {
      signal: controller.signal,
    });
    controller.abort();
    expect(active?.aborted).toBe(true);
    expect(await pending).toEqual({ ok: false, error: 'cancelled' });
  });
});
