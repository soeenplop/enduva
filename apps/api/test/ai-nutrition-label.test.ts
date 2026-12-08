// Nutrition label scans (#472) against recorded fixtures: a German label (per 100 g) and a US label (per serving,
// sodium) both become the right values per 100 g; what the model couldn't read stays empty; and the server's repair
// of the model's transcription.
import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { labelResult } from '../src/ai/nutrition/label.js';
import { type LabelOutput, nutritionLabelPrompt } from '../src/ai/prompts/nutrition-label.js';
import { runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { LABEL_PHOTO_DE, LABEL_PHOTO_EN } from './nutrition-label-fixtures.js';

vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));

const USER = '00000000-0000-4000-8000-000000000001';
const PHOTOS = { de: LABEL_PHOTO_DE, en: LABEL_PHOTO_EN } as const;

async function scan(locale: 'de' | 'en') {
  const model = replay(loadRecording(`nutrition-label-${locale}`, nutritionLabelPrompt));
  const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, nutritionLabelPrompt, {
    userId: USER,
    input: { photo: { data: PHOTOS[locale], mediaType: 'image/jpeg' } },
    locale,
  });
  expect(outcome.status).toBe('done');
  if (outcome.status !== 'done') throw new Error('not done');
  expect(outcome.prompt).toBe('nutrition-label@1');
  expect(model.doGenerateCalls).toHaveLength(1);
  return labelResult(outcome.output);
}

describe('nutrition label prompt', () => {
  it('reads a German label per 100 g and leaves the blurred fibre empty', async () => {
    expect(await scan('de')).toEqual({
      name: 'Kernige Haferflocken',
      brand: 'Kölln',
      basis: 'g',
      nutrients: {
        energyKcal: 372,
        energyKj: 1573,
        protein: 13.5,
        fat: 7,
        saturatedFat: 1.3,
        carbohydrate: 58.7,
        sugar: 0.7,
        fibre: null,
        salt: 0.02,
        water: null,
        alcohol: null,
      },
      serving: { amount: 40, unit: 'g' },
      barcode: '4000540000108',
    });
  });

  it('converts a US label per serving to 100 g, sodium to salt, and leaves brand and barcode empty', async () => {
    expect(await scan('en')).toEqual({
      name: 'Creamy Peanut Butter',
      brand: null,
      basis: 'g',
      nutrients: {
        // 2 tbsp (32 g): × 3.125. kJ from kcal; salt = 140 mg sodium × 2.5.
        energyKcal: 593.8,
        energyKj: 2484,
        protein: 25,
        fat: 50,
        saturatedFat: 9.38,
        carbohydrate: 21.88,
        sugar: 9.38,
        fibre: 6.25,
        salt: 1.09,
        water: null,
        alcohol: null,
      },
      serving: { amount: 32, unit: 'g' },
      barcode: null,
    });
  });

  it('sends the photo only, as an image', () => {
    const rendered = nutritionLabelPrompt.render({ photo: { data: LABEL_PHOTO_DE, mediaType: 'image/jpeg' } }, 'de');
    expect(rendered.prompt).toBe('The nutrition label is in the photo.');
    expect(rendered.image?.data).toBe(LABEL_PHOTO_DE);
  });
});

describe("repairing the model's transcription", () => {
  const values = {
    energyKcal: null,
    energyKj: 1000,
    fat: 120,
    saturatedFat: -1,
    carbohydrate: 30,
    sugar: null,
    fibre: null,
    protein: 5,
    salt: null,
    sodiumMg: null,
  };
  const output = (overrides: Partial<LabelOutput>): LabelOutput => ({
    name: '  Müsli\u0000 ',
    brand: '',
    basis: null,
    valuesPer: '100',
    values,
    serving: null,
    barcode: null,
    ...overrides,
  });

  it('drops impossible values, derives kcal from kJ and cleans the text', () => {
    const result = labelResult(output({}));
    expect(result.name).toBe('Müsli');
    expect(result.brand).toBeNull();
    expect(result.nutrients).toMatchObject({ energyKj: 1000, energyKcal: 239, fat: null, saturatedFat: null });
    expect(result.nutrients).toMatchObject({ carbohydrate: 30, protein: 5, sugar: null });
  });

  it('leaves every value empty when the column is unclear or a serving has no size', () => {
    for (const result of [
      labelResult(output({ valuesPer: null })),
      labelResult(output({ valuesPer: 'serving', serving: null })),
    ])
      expect(Object.values(result.nutrients).every((value) => value === null)).toBe(true);
  });

  it('keeps a barcode only if it is a valid GTIN', () => {
    expect(labelResult(output({ barcode: '4 000540 000108' })).barcode).toBe('4000540000108');
    expect(labelResult(output({ barcode: '4000540000109' })).barcode).toBeNull();
    expect(labelResult(output({ barcode: '12345' })).barcode).toBeNull();
  });

  it('takes the basis from the serving unit only for values read per serving', () => {
    const serving = { amount: 250, unit: 'ml' } as const;
    expect(labelResult(output({ valuesPer: 'serving', serving })).basis).toBe('ml');
    // A per-100 column with an unclear unit stays unclear.
    expect(labelResult(output({ serving })).basis).toBeNull();
    expect(labelResult(output({ serving: { amount: 0, unit: 'ml' } })).serving).toBeNull();
  });

  it('keeps converted energy within the same ceilings as printed energy', () => {
    const energy = (energyKcal: number | null, energyKj: number | null) =>
      labelResult(output({ values: { ...values, energyKcal, energyKj } })).nutrients;
    // 3,800 kJ passes its ceiling but would be 908 kcal, more than 100 g can hold.
    expect(energy(null, 3800)).toMatchObject({ energyKj: 3800, energyKcal: null });
    expect(energy(null, 1573)).toMatchObject({ energyKcal: 376 });
    expect(energy(372, null)).toMatchObject({ energyKj: 1556 });
  });
});
