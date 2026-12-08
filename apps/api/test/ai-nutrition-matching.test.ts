// Catalog matching (task 3.8b): the searches built for an item, the energy-density penalty and the AI estimate
// fallback. The match rate against a catalog is ai-nutrition-matching.e2e.test.ts.
import { describe, expect, it } from 'vitest';

import { aiEstimate, energyPenalty, rewordings, searchesOf } from '../src/ai/nutrition/matching.js';
import { recognitionItems } from '../src/ai/nutrition/recognition.js';

describe('catalog matching searches', () => {
  it('rewords into the BLS vocabulary: synonyms, word endings and split compounds', () => {
    expect(rewordings('Spaghetti')).toEqual(['teigwaren']);
    expect(rewordings('Erdbeermarmelade')).toEqual(['konfitüre']);
    expect(rewordings('Brokkoli gedünstet')).toEqual(['broccoli gedünstet']);
    expect(rewordings('Hähnchenbrust')).toEqual(['hähnchen brust']);
    expect(rewordings('Haferflocken')).toEqual(['hafer flocken']);
    // A head alone, or one with too short a rest, isn't split; nothing to reword gives nothing.
    expect(rewordings('Reis')).toEqual([]);
    expect(rewordings('Rinde')).toEqual([]);
    expect(rewordings('Banane')).toEqual([]);
  });

  it('searches the term, the name and their rewordings first, single words last', () => {
    expect(searchesOf({ name: 'Naturjoghurt', searchTerm: 'Joghurt natur' })).toEqual([
      { query: 'joghurt natur', tier: 0 },
      { query: 'naturjoghurt', tier: 0 },
      { query: 'joghurt', tier: 0 },
      { query: 'natur', tier: 1 },
    ]);
    expect(searchesOf({ name: 'Banane', searchTerm: 'banane ' })).toEqual([{ query: 'banane', tier: 0 }]);
  });
});

describe('energy-density penalty', () => {
  it('is zero for a matching density or an unknown value, grows with the ratio and is capped', () => {
    expect(energyPenalty(117, 117)).toBe(0);
    expect(energyPenalty(null, 130)).toBe(0);
    expect(energyPenalty(351, null)).toBe(0);
    // Raw rice (351 kcal) for an estimate of cooked rice (130 kcal) loses more than cooked rice (117 kcal).
    expect(energyPenalty(351, 130)).toBeGreaterThan(energyPenalty(117, 130) + 0.4);
    expect(energyPenalty(900, 1)).toBe(1.5);
    // Near-zero foods are smoothed: black coffee (1 kcal) for a milky coffee (36 kcal) isn't ruled out.
    expect(energyPenalty(1, 36)).toBeLessThan(0.6);
  });
});

describe('AI estimate fallback', () => {
  it('is the item’s own estimate per 100 g', () => {
    const [item] = recognitionItems([
      {
        name: 'Injera',
        searchTerm: 'Injera',
        grams: 150,
        confidence: 'medium',
        nutrients: {
          energyKcal: 135,
          protein: 4.5,
          fat: null,
          saturatedFat: null,
          carbohydrate: 28,
          sugar: null,
          fibre: null,
          salt: null,
          alcohol: null,
        },
      },
    ]);
    expect(aiEstimate(item!)).toEqual({
      source: 'ai_estimate',
      ref: null,
      name: 'Injera',
      brand: null,
      basis: 'g',
      energyKcal: 90,
      protein: 3,
      carbohydrate: 18.7,
      fat: null,
    });
  });
});
