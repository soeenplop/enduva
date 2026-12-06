import type { FoodAttribution, FoodNutrients, ServingUnit } from '@enduva/api-client';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

/** One serving unit, translated ("1 slice"). */
export const servingName: Readonly<Record<ServingUnit, () => string>> = {
  piece: m.serving_piece,
  slice: m.serving_slice,
  portion: m.serving_portion,
  cup: m.serving_cup,
  glass: m.serving_glass,
  tablespoon: m.serving_tablespoon,
  teaspoon: m.serving_teaspoon,
  handful: m.serving_handful,
};

/** The nutrient rows of a food, in label order, with their unit. Sub-values ("of which") are indented. */
export const nutrientRows: readonly { key: keyof FoodNutrients; label: () => string; unit: string; sub?: true }[] = [
  { key: 'energyKcal', label: m.nutrient_energy, unit: 'kcal' },
  { key: 'fat', label: m.nutrient_fat, unit: 'g' },
  { key: 'saturatedFat', label: m.nutrient_saturated_fat, unit: 'g', sub: true },
  { key: 'carbohydrate', label: m.nutrient_carbohydrate, unit: 'g' },
  { key: 'sugar', label: m.nutrient_sugar, unit: 'g', sub: true },
  { key: 'fibre', label: m.nutrient_fibre, unit: 'g' },
  { key: 'protein', label: m.nutrient_protein, unit: 'g' },
  { key: 'salt', label: m.nutrient_salt, unit: 'g' },
  { key: 'water', label: m.nutrient_water, unit: 'g' },
  { key: 'alcohol', label: m.nutrient_alcohol, unit: 'g' },
];

/** A nutrient amount in the page's language, with at most one decimal (energy without). */
export const formatAmount = (value: number, unit: string) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: unit === 'kcal' ? 0 : 1 }).format(value);

/**
 * The credit a dataset's licence requires wherever its foods are shown: name, publisher, licence (linked) and that
 * we changed the data. The full data-sources page is G1.2.
 */
export function Attributions({ attributions }: Readonly<{ attributions: readonly FoodAttribution[] }>) {
  if (attributions.length === 0) return null;
  return (
    <aside aria-label={m.food_attribution_label()} className="flex flex-col gap-1 text-small text-muted">
      {attributions.map((attribution) => (
        <p key={attribution.source}>
          <a href={attribution.url} target="_blank" rel="noreferrer" className="underline">
            {m.food_attribution({ name: attribution.name, publisher: attribution.publisher })}
          </a>
          {' · '}
          <a href={attribution.licenceUrl} target="_blank" rel="noreferrer license" className="underline">
            {m.food_attribution_licence({ licence: attribution.licence })}
          </a>
          {attribution.modified && ` · ${m.food_attribution_modified()}`}
        </p>
      ))}
    </aside>
  );
}
