import type { AppleDeletionStatus } from './functions';

/** The parts of the Apple status query the delete step depends on. */
export interface AppleLookup {
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly data: AppleDeletionStatus | undefined;
}

/**
 * What the delete step shows (task 0.14). Deleting waits for **this** attempt's lookup: while any fetch is in flight,
 * cached data from an earlier attempt doesn't count, since the account may have been linked to Apple since.
 * `unknown` (the lookup failed): deletion stays possible, with the manual instructions.
 */
export function appleDeletionGate(lookup: AppleLookup): { loading: boolean; reauth: boolean; unknown: boolean } {
  const loading = lookup.isPending || lookup.isFetching;
  return {
    loading,
    reauth: !loading && lookup.data?.linked === true && !lookup.data.revocable,
    unknown: !loading && (lookup.isError || lookup.data === null),
  };
}
