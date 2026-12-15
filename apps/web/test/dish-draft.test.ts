// A recipe or dish form's draft in this browser (#663): kept across a reload, restored with its typed amounts, and
// cleared only by a form for the same recipe or dish.
import type { DishIngredient } from '@enduva/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toRows, yieldDraft } from '../src/nutrition/Dishes';
import {
  clearDishDraft,
  draftOf,
  draftRows,
  loadDishDraft,
  storeDishDraft,
  toDraft,
} from '../src/nutrition/dish-draft';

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

describe('dish draft', () => {
  it('restores a stored draft with its typed amounts', () => {
    const rows = toRows([beans]).map((row) => ({ ...row, amount: '25' }));
    storeDishDraft('user-1', toDraft('dish:new', 'Chili', yieldDraft(4, null), rows));

    const draft = loadDishDraft('user-1', 'dish:new');
    expect(draft).toMatchObject({ target: 'dish:new', name: 'Chili', yield: { servings: '4', totalGrams: '' } });
    const restored = draftRows(draft!);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ base: beans, amount: '25' });
    expect(restored[0]!.key).not.toBe(rows[0]!.key);
  });

  it('tells an unchanged form from a draft', () => {
    const saved = { name: 'Chili', servings: 4, totalGrams: null, ingredients: [beans] };
    const unchanged = toDraft('recipe:r1', 'Chili', yieldDraft(4, null), toRows([beans]));
    expect(JSON.stringify(unchanged)).toBe(JSON.stringify(draftOf('recipe:r1', saved)));
    expect(JSON.stringify(draftOf('recipe:new'))).toBe(
      JSON.stringify(toDraft('recipe:new', '', yieldDraft(null, null), [])),
    );
  });

  it('keeps one draft per account, only for the recipe or dish it belongs to', () => {
    storeDishDraft('user-1', toDraft('recipe:r1', 'Soup', yieldDraft(null, null), []));
    expect(loadDishDraft('user-1', 'recipe:r1')?.name).toBe('Soup');
    expect(loadDishDraft('user-1', 'recipe:new')).toBeUndefined();
    expect(loadDishDraft('user-1', 'dish:r1')).toBeUndefined();
    expect(loadDishDraft('user-2', 'recipe:r1')).toBeUndefined();
  });

  it('clears only the draft of the target that was saved or discarded', () => {
    storeDishDraft('user-1', toDraft('recipe:new', 'Chili', yieldDraft(null, null), []));
    // Saving another recipe leaves the unsaved new one alone.
    clearDishDraft('user-1', 'recipe:r2');
    clearDishDraft('user-1', 'dish:new');
    expect(loadDishDraft('user-1', 'recipe:new')?.name).toBe('Chili');
    clearDishDraft('user-1', 'recipe:new');
    expect(loadDishDraft('user-1', 'recipe:new')).toBeUndefined();
  });

  it('ignores unreadable or missing storage', () => {
    localStorage.setItem('enduva.dish-draft.user-1', '{not json');
    expect(loadDishDraft('user-1', 'dish:new')).toBeUndefined();

    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', undefined);
    expect(loadDishDraft('user-1', 'dish:new')).toBeUndefined();
    expect(() => storeDishDraft('user-1', draftOf('dish:new'))).not.toThrow();
    expect(() => clearDishDraft('user-1', 'dish:new')).not.toThrow();
  });
});
