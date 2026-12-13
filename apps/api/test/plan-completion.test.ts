// Completion matching never fails the write that runs it (task 4.1, ADR-0009): a failure in its savepoint is reported
// with safe fields only and swallowed.
import type { Transaction } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/error-tracking.js', () => ({ captureError: vi.fn() }));

const { captureError } = await import('../src/error-tracking.js');
const { CompletionMatchingError, refreshCompletion } = await import('../src/plans/completion.js');

describe('refreshCompletion', () => {
  it('reports a failed matching without its message and lets the write go on', async () => {
    const failing = {
      transaction: () => Promise.reject(new Error('invalid input syntax for type double precision: "secret"')),
    } as unknown as Transaction;
    await expect(refreshCompletion(failing, { kind: 'activity', id: 'a' }, true)).resolves.toBeUndefined();
    const reported = vi.mocked(captureError).mock.calls[0]![0];
    expect(reported).toBeInstanceOf(CompletionMatchingError);
    expect((reported as Error).message).not.toContain('secret');
  });
});
