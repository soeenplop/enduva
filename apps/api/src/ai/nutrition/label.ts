// Nutrition label scans (#472): the model's transcription of a label, repaired into per-100 g/ml values. The model
// never calculates: a per-serving column is converted here with the printed serving size, and sodium becomes salt
// (salt = sodium × 2.5, the EU labelling rule). Values outside what 100 g of any food can hold become unknown.
import { isGtin, type NutritionLabel } from '@enduva/contracts';

import type { LabelOutput } from '../prompts/nutrition-label.js';

/**
 * A label photo's object key in the meal-photo bucket: under `labels/`, apart from the recognitions' photos, so a scan
 * id can never reach a recognition's photo. Still under `<user_id>/`, so the sweep, the export and the account
 * deletion cover it. UUIDs in canonical lower case.
 */
export const labelPhotoPath = (userId: string, scanId: string) =>
  `${userId.toLowerCase()}/labels/${scanId.toLowerCase()}`;

type Result = Omit<NutritionLabel, 'prompt' | 'model'>;

const text = (value: string | null, max: number) => {
  const clean = (value ?? '')
    .toWellFormed()
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return clean === '' ? null : clean;
};

/** `value` per 100 g/ml if it is a number in [0, max], rounded to `decimals`; `null` otherwise. */
const per100 = (value: number | null, factor: number | null, max: number, decimals = 2) => {
  if (value === null || factor === null || !Number.isFinite(value) || value < 0) return null;
  const scaled = value * factor;
  const step = 10 ** decimals;
  return scaled <= max ? Math.round(scaled * step) / step : null;
};

/** The label's values per 100 g or ml, its serving size and its barcode, as far as the model could read them. */
export function labelResult(output: LabelOutput): Result {
  const { amount, unit } = output.serving ?? { amount: Number.NaN, unit: 'g' };
  const serving = Number.isFinite(amount) && amount > 0 && amount <= 5000 ? { amount, unit } : null;
  const factor =
    output.valuesPer === '100' ? 1 : output.valuesPer === 'serving' && serving ? 100 / serving.amount : null;
  const v = output.values;
  const grams = (value: number | null) => per100(value, factor, 100);
  let energyKcal = per100(v.energyKcal, factor, 900, 1);
  let energyKj = per100(v.energyKj, factor, 3800, 1);
  // One energy unit printed: the other is a unit conversion, not an estimate.
  // Converted values pass the same ceilings as printed ones.
  if (energyKj === null && energyKcal !== null) energyKj = per100(energyKcal * 4.184, 1, 3800, 0);
  if (energyKcal === null && energyKj !== null) energyKcal = per100(energyKj / 4.184, 1, 900, 1);
  const salt = grams(v.salt) ?? per100(v.sodiumMg === null ? null : (v.sodiumMg * 2.5) / 1000, factor, 100);
  const digits = (output.barcode ?? '').replace(/[\s-]/g, '');
  return {
    name: text(output.name, 200),
    brand: text(output.brand, 100),
    // A printed serving's unit names the basis only of values read from the serving column.
    basis: output.basis ?? (output.valuesPer === 'serving' ? (serving?.unit ?? null) : null),
    nutrients: {
      energyKcal,
      energyKj,
      protein: grams(v.protein),
      fat: grams(v.fat),
      saturatedFat: grams(v.saturatedFat),
      carbohydrate: grams(v.carbohydrate),
      sugar: grams(v.sugar),
      fibre: grams(v.fibre),
      salt,
      water: null,
      alcohol: null,
    },
    serving,
    barcode: isGtin(digits) ? digits : null,
  };
}
