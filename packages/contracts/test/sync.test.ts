import { describe, expect, it } from 'vitest';

import { SyncMutation, SyncPushRequest } from '../src/index.js';

const base = {
  mutationId: '0190f5a0-0000-7000-8000-000000000001',
  entity: 'note',
  entityId: '0190f5a0-0000-7000-8000-000000000002',
};

describe('sync push body', () => {
  it.each([
    { ...base, op: 'upsert', payload: {} },
    { ...base, op: 'upsert', baseVersion: 3, payload: { title: 'x' }, clientTime: '2026-11-30T10:00:00+01:00' },
    { ...base, op: 'delete', baseVersion: 1 },
    { ...base, op: 'restore', baseVersion: 2, payload: { title: 'x' } },
  ])('accepts %j', (mutation) => {
    expect(SyncMutation.safeParse(mutation).success).toBe(true);
  });

  it.each([
    { ...base, op: 'upsert' },
    { ...base, op: 'delete' },
    { ...base, op: 'delete', baseVersion: 1, payload: {} },
    { ...base, op: 'upsert', baseVersion: 0, payload: {} },
    { ...base, op: 'upsert', payload: {}, extra: 1 },
    { ...base, entity: 'Note', op: 'upsert', payload: {} },
    { ...base, op: 'restore', payload: {} },
    { ...base, op: 'restore', baseVersion: 2 },
    { ...base, op: 'patch', baseVersion: 2, payload: {} },
  ])('refuses %j', (mutation) => {
    expect(SyncMutation.safeParse(mutation).success).toBe(false);
  });

  it('takes 1 to 100 mutations', () => {
    const one = { ...base, op: 'delete', baseVersion: 1 };
    expect(SyncPushRequest.safeParse({ mutations: [] }).success).toBe(false);
    expect(SyncPushRequest.safeParse({ mutations: Array(100).fill(one) }).success).toBe(true);
    expect(SyncPushRequest.safeParse({ mutations: Array(101).fill(one) }).success).toBe(false);
  });
});
