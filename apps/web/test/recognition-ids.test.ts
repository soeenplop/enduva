import { describe, expect, it } from 'vitest';
import { recognitionEntryIds, saveOutcome, uuidV5 } from '../src/nutrition/entry-ids.server';

describe('recognition entry ids', () => {
  it('computes RFC 9562 version 5 UUIDs', () => {
    // The RFC's example: "www.example.com" in the DNS namespace.
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });

  it('keeps an entry id per user and item across attempts, with a mutation id per attempt', () => {
    const user = '3d2c1b0a-9f8e-4d7c-8b6a-5e4f3a2b1c0d';
    const recognition = '6f0f4b52-6a52-4c0e-9a51-1e3f8f0a8a11';
    const attempt = '0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9';
    const first = recognitionEntryIds(user, recognition, true, 'i1', attempt);
    expect(recognitionEntryIds(user, recognition, true, 'i1', attempt)).toEqual(first);
    expect(first.entityId).not.toBe(first.mutationId);
    // After a rejection the page starts a new attempt: the same entry, a fresh mutation (not the stored rejection).
    const retry = recognitionEntryIds(user, recognition, true, 'i1', 'c9d8e7f6-a5b4-4c3d-9e2f-1a0b9c8d7e6f');
    expect(retry.entityId).toBe(first.entityId);
    expect(retry.mutationId).not.toBe(first.mutationId);
    const others = [
      recognitionEntryIds(user, recognition, true, 'i2', attempt),
      recognitionEntryIds(user, recognition, false, 'i1', attempt),
      recognitionEntryIds(user, '0a4e7a51-1f6b-4b1e-8d1a-3c3a0b8e2f10', true, 'i1', attempt),
      recognitionEntryIds('7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918', recognition, true, 'i1', attempt),
    ];
    for (const other of others) {
      expect(other.entityId).not.toBe(first.entityId);
      expect(other.mutationId).not.toBe(first.mutationId);
    }
  });

  it('counts applied, duplicate and existing entries as saved, and names a missing consent', () => {
    expect(saveOutcome(['a', 'b'], [{ status: 'applied' }, { status: 'conflict' }])).toEqual({
      saved: ['a', 'b'],
      error: null,
    });
    expect(
      saveOutcome(['a', 'b'], [{ status: 'applied' }, { status: 'rejected', reason: 'consent_required' }]),
    ).toEqual({ saved: ['a'], error: 'consent_required' });
    expect(saveOutcome(['a'], [{ status: 'rejected', reason: 'invalid_payload' }])).toEqual({
      saved: [],
      error: 'failed',
    });
  });
});
