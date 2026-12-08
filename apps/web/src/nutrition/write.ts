import { useQueryClient } from '@tanstack/react-query';
import type { Outcome, StrengthError } from '../strength/outcome';
import { leaveOnSessionError, settle } from '../strength/queries';

/** A failed write as the forms show it; session errors leave the page instead. */
export type WriteError = Exclude<StrengthError, 'signed_out' | 'account_changed'>;

/**
 * Runs a diary, body or goal write and refreshes the cached reads under `scope` (['diary', userId], ['body', userId]
 * or ['targets', userId]), plus the targets, which depend on the goal, the weight and the day's training.
 * Answers the data, or the error to show; a session error navigates away (and answers undefined).
 */
export function useWrite(scope: readonly unknown[], redirectTo: string) {
  const queryClient = useQueryClient();
  return async <T>(call: Promise<Outcome<T>>): Promise<{ ok: true; data: T } | { ok: false; error: WriteError }> => {
    const outcome = await settle(call);
    if (outcome.ok) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: scope }),
        queryClient.invalidateQueries({ queryKey: ['targets', scope[1]] }),
      ]);
      return outcome;
    }
    if (leaveOnSessionError(outcome.error, redirectTo)) return new Promise(() => {});
    // A stale or missing row: show the current state.
    if (outcome.error === 'conflict' || outcome.error === 'not_found')
      await queryClient.invalidateQueries({ queryKey: scope });
    return { ok: false, error: outcome.error as WriteError };
  };
}

/** A form's or button's write state: nothing yet, running, or the error to show. */
export type Status = 'idle' | 'pending' | { readonly error: string };
