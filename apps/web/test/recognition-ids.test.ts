import { describe, expect, it } from 'vitest';
import { recognitionEntryIds, saveOutcome, uuidV5 } from '../src/nutrition/entry-ids.server';

describe('recognition entry ids', () => {
  it('computes RFC 9562 version 5 UUIDs', () => {
    // The RFC's example: "www.example.com" in the DNS namespace.
    expect(uuidV5('www.example.com', '6ba7b810-9dad-11d1-80b4-00c04fd430c8')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });

  it('gives an item the same ids on every attempt, and other items or estimates other ids', () => {
    const recognition = '6f0f4b52-6a52-4c0e-9a51-1e3f8f0a8a11';
    const first = recognitionEntryIds(recognition, true, 'i1');
    expect(recognitionEntryIds(recognition, true, 'i1')).toEqual(first);
    expect(first.entityId).not.toBe(first.mutationId);
    const others = [
      recognitionEntryIds(recognition, true, 'i2'),
      recognitionEntryIds(recognition, false, 'i1'),
      recognitionEntryIds('0a4e7a51-1f6b-4b1e-8d1a-3c3a0b8e2f10', true, 'i1'),
    ];
    for (const other of others) expect(other.entityId).not.toBe(first.entityId);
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
