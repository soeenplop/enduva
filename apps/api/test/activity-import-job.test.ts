import { describe, expect, it, vi } from 'vitest';

import { handleImportJob, ImportAttemptFailed, type ImportJob } from '../src/activity-import/job.js';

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
