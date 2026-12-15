import { describe, expect, it, vi } from 'vitest';

import { loadWorkerEnv } from '../src/config/env.js';
import { runStorageSweeps, type StorageSweep } from '../src/storage/sweeps.js';

const sweep = (name: string, run: StorageSweep['run']): StorageSweep => ({
  done: `${name} done`,
  failed: `${name} failed`,
  run,
});

describe('runStorageSweeps', () => {
  it('touches no bucket while the cutover guard pauses it', async () => {
    const run = vi.fn(async () => ({ removed: 1 }));
    const onDone = vi.fn();
    const onError = vi.fn();
    await runStorageSweeps([sweep('streams', run), sweep('imports', run)], { paused: true, onDone, onError });
    expect(run).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('runs every sweep otherwise, reports what removed something, and goes on after a failure', async () => {
    const onDone = vi.fn();
    const onError = vi.fn();
    const failure = new Error('storage down');
    const last = vi.fn(async () => ({ removed: 2 }));
    await runStorageSweeps(
      [
        sweep('streams', async () => ({ removed: 0 })),
        sweep('imports', async () => Promise.reject(failure)),
        sweep('photos', last),
      ],
      { paused: false, onDone, onError },
    );
    expect(onError).toHaveBeenCalledWith(failure, 'imports failed');
    expect(last).toHaveBeenCalledOnce();
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ removed: 2 }, 'photos done');
  });
});

describe('the worker cutover guard', () => {
  const base = { DATABASE_URL: 'postgresql://enduva_worker_login:x@127.0.0.1:54340/enduva' };
  it('is read from AUTH_USERS_CREATED_AFTER, empty meaning off', () => {
    expect(loadWorkerEnv({ ...base, AUTH_USERS_CREATED_AFTER: '2026-12-15T09:00:00Z' }).AUTH_USERS_CREATED_AFTER).toBe(
      Date.parse('2026-12-15T09:00:00Z'),
    );
    expect(loadWorkerEnv({ ...base, AUTH_USERS_CREATED_AFTER: '' }).AUTH_USERS_CREATED_AFTER).toBeUndefined();
    expect(() => loadWorkerEnv({ ...base, AUTH_USERS_CREATED_AFTER: 'tomorrow' })).toThrow();
  });
});
