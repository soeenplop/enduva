import type { AiRecognition, AiRecognitionItem } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import {
  choiceKcal,
  entryFor,
  estimateNutrients,
  initialDrafts,
  parseAmount,
  stepOf,
} from '../src/nutrition/recognition';

const nutrients = {
  energyKcal: 490,
  energyKj: null,
  protein: 19,
  fat: 17,
  saturatedFat: 8,
  carbohydrate: 63,
  sugar: 6,
  fibre: 4,
  salt: 1.6,
  water: null,
  alcohol: 0,
};
const bake: AiRecognitionItem = {
  id: 'i1',
  name: 'Pasta bake',
  searchTerm: 'pasta bake',
  grams: 350,
  confidence: 'medium',
  nutrients,
  matches: [
    {
      source: 'bls',
      ref: 'X100',
      name: 'Nudelauflauf',
      brand: null,
      basis: 'g',
      energyKcal: 150,
      protein: 7,
      carbohydrate: 18,
      fat: 5,
    },
  ],
};
const dressing: AiRecognitionItem = {
  ...bake,
  id: 'i2',
  name: 'Dressing',
  grams: 20,
  nutrients: { ...nutrients, energyKcal: 70 },
  matches: [{ ...bake.matches[0]!, source: 'ai_estimate', ref: null, name: 'Dressing', energyKcal: 350 }],
};

const recognition = (patch: Partial<AiRecognition>): AiRecognition => ({
  id: '6f0f4b52-6a52-4c0e-9a51-1e3f8f0a8a11',
  status: 'ready',
  error: null,
  source: 'ai_text',
  text: 'Pasta bake',
  items: [bake],
  questions: [{ id: 'q1', text: 'Cheese?', options: ['No', 'Yes'] }],
  answers: [],
  refined: false,
  answerable: true,
  locale: 'en',
  prompt: null,
  model: null,
  createdAt: '2026-12-08T12:00:00Z',
  completedAt: '2026-12-08T12:00:05Z',
  ...patch,
});

describe('recognition review', () => {
  it('starts with the best catalog match, or the estimate when only the AI estimate fits', () => {
    expect(initialDrafts([bake, dressing])).toEqual([
      { id: 'i1', choice: 0, amount: '350', kept: true },
      { id: 'i2', choice: 'estimate', amount: '20', kept: true },
    ]);
  });

  it('takes amounts between 0 and 10,000 with a decimal comma', () => {
    expect(parseAmount('12,5')).toBe(12.5);
    expect(parseAmount('')).toBeUndefined();
    expect(parseAmount('0')).toBeUndefined();
    expect(parseAmount('10001')).toBeUndefined();
  });

  it('scales the kcal of a match per 100 g and of the estimate from its grams', () => {
    expect(choiceKcal(bake, 0, 200)).toBe(300);
    expect(choiceKcal(bake, 'estimate', 175)).toBe(245);
    expect(estimateNutrients(bake, 700)).toMatchObject({ energyKcal: 980, salt: 3.2, water: null });
  });

  it('logs a chosen food with its full values and the recognition as source', () => {
    const food = {
      source: 'bls' as const,
      ref: 'X100',
      name: 'Nudelauflauf',
      brand: null,
      basis: 'g' as const,
      nutrients: { energyKcal: 150, salt: 0.5 },
      servings: [],
    };
    expect(entryFor({ date: '2026-12-08', meal: 'dinner' }, recognition({}), bake, 300, food)).toMatchObject({
      date: '2026-12-08',
      meal: 'dinner',
      foodSource: 'bls',
      foodRef: 'X100',
      name: 'Nudelauflauf',
      amount: 300,
      amountUnit: 'g',
      servingUnit: null,
      nutrients: { energyKcal: 450, salt: 1.5, protein: null },
      source: 'ai_text',
    });
  });

  it('logs the AI estimate as a named entry without a food', () => {
    const entry = entryFor({ date: '2026-12-08', meal: 'lunch' }, recognition({}), bake, 175, 'estimate');
    expect(entry).toMatchObject({ foodSource: null, foodRef: null, name: 'Pasta bake', amount: 175, amountUnit: 'g' });
    expect(entry.nutrients.energyKcal).toBe(245);
  });

  it('asks the questions once, unless skipped, refined or not answerable', () => {
    expect(stepOf(recognition({ status: 'pending' }), false)).toBe('working');
    expect(stepOf(recognition({}), false)).toBe('questions');
    expect(stepOf(recognition({}), true)).toBe('review');
    expect(stepOf(recognition({ refined: true, answerable: false }), false)).toBe('review');
    expect(stepOf(recognition({ questions: [], answerable: false }), false)).toBe('review');
    expect(stepOf(recognition({ status: 'failed', error: 'output_invalid' }), false)).toBe('failed');
    expect(stepOf(recognition({ status: 'awaiting_upload' }), false)).toBe('failed');
  });
});
