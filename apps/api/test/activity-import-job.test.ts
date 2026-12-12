import { type Database, type Transaction, withWorkerTx } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { handleImportJob, ImportAttemptFailed, type ImportJob, runImport } from '../src/activity-import/job.js';

import { ImportError } from '../src/activity-import/parsed.js';
import type { Storage } from '../src/storage/storage.js';
import { SyncRegistry } from '../src/sync/entity.js';

vi.mock('@enduva/db', { spy: true });

// The job boundary: pg-boss stores whatever the handler throws in the job row, so it only ever gets a fixed error.
const job = (retryCount: number): ImportJob => ({
  id: 'job',
  data: { userId: '0000000a-0000-4000-8000-00000000000a', importId: '0000000a-0000-4000-8000-0000000000aa' },
  retryCount,
  retryLimit: 2,
});
// What a database error can look like: its message quotes the parameters it was writing.
const leaky = () => new Error('insert into app.activity_streams … params: {"heartRate":[142,143]}');

describe('handleImportJob', () => {
  it('passes the outcome of a successful run through', async () => {
    const fail = vi.fn();
    expect(await handleImportJob(job(0), async () => 'done', fail, vi.fn())).toBe('done');
    expect(fail).not.toHaveBeenCalled();
  });

  it('reports the original error but hands pg-boss only a fixed one while retries remain', async () => {
    const report = vi.fn();
    const fail = vi.fn();
    const thrown = await handleImportJob(job(1), () => Promise.reject(leaky()), fail, report).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ImportAttemptFailed);
    expect(JSON.stringify({ message: (thrown as Error).message, stack: (thrown as Error).stack })).not.toContain(
      'heartRate',
    );
    expect((thrown as Error).cause).toBeUndefined();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('heartRate') }));
    expect(fail).not.toHaveBeenCalled();
  });

  it('records internal_error on the last attempt and completes the job', async () => {
    const fail = vi.fn(async () => undefined);
    expect(await handleImportJob(job(2), () => Promise.reject(leaky()), fail, vi.fn())).toBe('internal_error');
    expect(fail).toHaveBeenCalledWith(job(2).data);
  });

  it('hands pg-boss a fixed error when even recording the failure fails', async () => {
    const report = vi.fn();
    const thrown = await handleImportJob(
      job(2),
      () => Promise.reject(leaky()),
      () => Promise.reject(leaky()),
      report,
    ).catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(ImportAttemptFailed);
    expect((thrown as Error).message).toBe('activity import attempt failed');
    expect(report).toHaveBeenCalledTimes(2);
  });
});

/** A run whose consent lock wait takes `consentWaitMs` and import row lock wait `rowWaitMs`; the download takes 12 s. */
function slowLocks(consentWaitMs: number, rowWaitMs: number) {
  let now = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ active: true }] })
    .mockResolvedValueOnce({ rows: [{}] })
    .mockResolvedValueOnce({ rowCount: 1 })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ rows: [{ active: true }] })
    .mockImplementationOnce(async () => {
      now += consentWaitMs;
      return { rows: [{}] };
    })
    .mockImplementationOnce(async () => {
      now += rowWaitMs;
      return { rows: [{ status: 'parsing', time_zone: 'UTC' }] };
    });
  const workerTx = vi
    .mocked(withWorkerTx)
    .mockImplementation(async (_db, _user, fn) => fn({ execute } as unknown as Transaction));
  const download = vi.fn(async () => {
    now += 12_000;
    return Uint8Array.of(1);
  });
  const parse = vi.fn();
  const run = () =>
    runImport(
      { db: {} as Database, storage: { download } as unknown as Storage, registry: new SyncRegistry([]), parse },
      job(0).data,
    );
  const restore = () => {
    workerTx.mockRestore();
    clock.mockRestore();
  };
  return { execute, download, parse, run, restore };
}

it('deducts consent and import row lock waits and the download from the phase budgets', async () => {
  const { execute, download, parse, run, restore } = slowLocks(270_000, 10_000);
  const parseTimeout = new ImportError('timeout');
  parse.mockRejectedValue(parseTimeout);
  const data = job(0).data;

  try {
    await expect(run()).rejects.toBe(parseTimeout);
    expect(download).toHaveBeenCalledWith('activity-files', `${data.userId}/${data.importId}`, 19_000);
    expect(parse).toHaveBeenCalledWith(Uint8Array.of(1), { timeZone: 'UTC' }, { timeoutMs: 7_000 });
    expect(execute).toHaveBeenCalledTimes(7);
  } finally {
    restore();
  }
});

it('retries without downloading when the lock waits used up the budget', async () => {
  // 300 s budget − 299.5 s of waits leaves less than the 1 s kept for cleanup.
  const { execute, download, parse, run, restore } = slowLocks(280_000, 19_500);

  try {
    await expect(run()).rejects.toMatchObject({ code: 'internal_error' });
    expect(download).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    // Nothing is recorded: the job boundary retries it.
    expect(execute).toHaveBeenCalledTimes(7);
  } finally {
    restore();
  }
});
