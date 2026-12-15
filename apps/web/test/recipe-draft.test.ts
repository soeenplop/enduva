// The recipe form's draft in this browser (#663): kept across a reload, restored with its typed amounts, cleared.
import type { DishIngredient } from '@enduva/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toRows, yieldDraft } from '../src/nutrition/Dishes';
import { draftRows, loadRecipeDraft, storeRecipeDraft, toDraft } from '../src/nutrition/recipe-draft';

const beans: DishIngredient = {
  foodSource: null,
  foodRef: null,
  name: 'Beans',
  amount: 400,
  amountUnit: 'g',
  nutrients: { energyKcal: 360, protein: 24, fat: null },
};

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('recipe draft', () => {
  it('restores a stored draft with its typed amounts', () => {
    const rows = toRows([beans]).map((row) => ({ ...row, amount: '25' }));
    storeRecipeDraft('user-1', toDraft(null, 'Chili', yieldDraft(4, null), rows));

    const draft = loadRecipeDraft('user-1', null);
    expect(draft).toMatchObject({ recipeId: null, name: 'Chili', yield: { servings: '4', totalGrams: '' } });
    const restored = draftRows(draft!);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ base: beans, amount: '25' });
    expect(restored[0]!.key).not.toBe(rows[0]!.key);
  });

  it('keeps one draft per account, only for the recipe it belongs to', () => {
    storeRecipeDraft('user-1', toDraft('recipe-1', 'Soup', yieldDraft(null, null), []));
    expect(loadRecipeDraft('user-1', 'recipe-1')?.name).toBe('Soup');
    expect(loadRecipeDraft('user-1', null)).toBeUndefined();
    expect(loadRecipeDraft('user-2', 'recipe-1')).toBeUndefined();
  });

  it('clears the draft, and ignores unreadable or missing storage', () => {
    storeRecipeDraft('user-1', toDraft(null, 'Chili', yieldDraft(null, null), []));
    storeRecipeDraft('user-1', undefined);
    expect(loadRecipeDraft('user-1', null)).toBeUndefined();

    localStorage.setItem('enduva.recipe-draft.user-1', '{not json');
    expect(loadRecipeDraft('user-1', null)).toBeUndefined();

    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', undefined);
    expect(loadRecipeDraft('user-1', null)).toBeUndefined();
    expect(() => storeRecipeDraft('user-1', undefined)).not.toThrow();
  });
});
