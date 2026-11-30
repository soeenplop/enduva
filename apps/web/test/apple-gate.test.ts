import { describe, expect, it } from 'vitest';

import { appleDeletionGate } from '../src/profile/apple-gate';

const lookup = (overrides: Partial<Parameters<typeof appleDeletionGate>[0]>) =>
  appleDeletionGate({ isPending: false, isFetching: false, isError: false, data: undefined, ...overrides });

describe('appleDeletionGate (task 0.14)', () => {
  it('keeps Delete disabled while the first lookup runs', () => {
    expect(lookup({ isPending: true, isFetching: true })).toEqual({ loading: true, reauth: false, unknown: false });
  });

  it('ignores a cached "not linked" while a fresh lookup for a reopened confirmation runs', () => {
    const stale = { linked: false, revocable: false };
    expect(lookup({ isFetching: true, data: stale })).toEqual({ loading: true, reauth: false, unknown: false });
  });

  it('asks for the Apple re-auth only for a linked account the server cannot revoke', () => {
    expect(lookup({ data: { linked: true, revocable: false } }).reauth).toBe(true);
    expect(lookup({ data: { linked: true, revocable: true } }).reauth).toBe(false);
    expect(lookup({ data: { linked: false, revocable: false } })).toEqual({
      loading: false,
      reauth: false,
      unknown: false,
    });
  });

  it('falls back to the manual instructions when the lookup fails', () => {
    expect(lookup({ data: null }).unknown).toBe(true);
    expect(lookup({ isError: true }).unknown).toBe(true);
  });
});
