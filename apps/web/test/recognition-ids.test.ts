import { describe, expect, it } from 'vitest';
import { dishMutations, recognitionEntryIds, saveOutcome, uuidV5 } from '../src/nutrition/entry-ids.server';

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

  it('saves an item or dish only when all its mutations are in', () => {
    expect(
      saveOutcome(
        ['a', 'dish:d', 'dish:d'],
        [{ status: 'applied' }, { status: 'applied' }, { status: 'rejected', reason: 'invalid_payload' }],
      ),
    ).toEqual({ saved: ['a'], error: 'failed' });
  });

  it('writes a recognised dish, its recipe if asked, and the share eaten (#612)', () => {
    const ids = (key: string) => ({ entityId: `id-${key}` });
    const nutrients = (kcal: number) => ({
      energyKcal: kcal,
      energyKj: null,
      protein: 10,
      fat: null,
      saturatedFat: null,
      carbohydrate: null,
      sugar: null,
      fibre: null,
      salt: null,
      water: null,
      alcohol: null,
    });
    const ingredients = [
      {
        foodSource: null,
        foodRef: null,
        name: 'Spaghetti',
        amount: 300,
        amountUnit: 'g' as const,
        nutrients: nutrients(474),
      },
      {
        foodSource: 'bls' as const,
        foodRef: 'X1',
        name: 'Hack',
        amount: 150,
        amountUnit: 'g' as const,
        nutrients: nutrients(375),
      },
    ];
    const target = { date: '2026-12-13', meal: 'dinner' as const };
    const [recipe, dish, entry] = dishMutations(ids, target, 'ai_text', {
      dishId: 'd1',
      name: 'Spaghetti Bolognese',
      fraction: 0.5,
      recipe: true,
      ingredients,
    });
    expect(recipe).toMatchObject({ entity: 'recipe', key: 'dish:d1:recipe', payload: { name: 'Spaghetti Bolognese' } });
    expect(dish).toMatchObject({
      entity: 'dish',
      key: 'dish:d1',
      payload: { recipeId: 'id-dish:d1:recipe', cookedOn: '2026-12-13', finished: false, ingredients },
    });
    expect(entry).toMatchObject({
      entity: 'diary_entry',
      key: 'dish:d1:entry',
      payload: {
        ...target,
        name: 'Spaghetti Bolognese',
        amount: 225,
        amountUnit: 'g',
        source: 'ai_text',
        dishId: 'id-dish:d1',
        dishFraction: 0.5,
        nutrients: expect.objectContaining({ energyKcal: 424.5, protein: 10, fat: null }),
      },
    });
    // Without a recipe: the dish alone, unlinked, and its entry.
    const plain = dishMutations(ids, target, 'ai_photo', {
      dishId: 'd1',
      name: 'X',
      fraction: 1,
      recipe: false,
      ingredients,
    });
    expect(plain.map((mutation) => mutation.entity)).toEqual(['dish', 'diary_entry']);
    expect(plain[0]!.payload).toMatchObject({ recipeId: null });
  });
});
