import { it, expect } from 'vitest';
import { rankFoods } from '../src/foods/ranking.js';

it('keeps exact names first and distinguishes identical references across sources', () => {
  const hits = [
    { source: 'bls', ref: '1', name: 'Milk', score: 4 },
    { source: 'bls', ref: '2', name: 'Milk A', score: 4 },
    { source: 'off', ref: '2', name: 'Milk B', score: 3.9 },
    { source: 'off', ref: '3', name: 'Milk C', score: 3.8 },
  ];
  const weights = new Map([
    ['off:2', 0.4],
    ['off:3', 0.75],
  ]);
  expect(rankFoods(hits, 'milk', weights, 3)).toEqual([hits[0], hits[3], hits[2]]);
  expect(rankFoods(hits, 'milk', new Map(), 2)).toEqual(hits.slice(0, 2));
});
