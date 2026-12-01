import type { ActivityImport } from '@enduva/api-client';
import { ACTIVITY_IMPORT_MAX_BYTES, activityImportErrors, activityImportStatuses } from '@enduva/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  importErrorMessage,
  importFormatLabel,
  importStatusLabel,
  isRetryableImportError,
} from '../src/imports/messages';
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

describe('import messages', () => {
  it('maps every contract error code and status to a non-empty string', () => {
    for (const code of activityImportErrors) expect(importErrorMessage(code).trim()).not.toBe('');
    for (const status of activityImportStatuses)
      expect(importStatusLabel({ status, duplicate: false }).trim()).not.toBe('');
    expect(importStatusLabel({ status: 'done', duplicate: true })).not.toBe(
      importStatusLabel({ status: 'done', duplicate: false }),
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
