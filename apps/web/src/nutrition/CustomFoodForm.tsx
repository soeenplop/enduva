import type { CustomFood, FoodBasis, NutritionLabel, ServingUnit } from '@enduva/api-client';
import { ServingUnit as ServingUnitSchema } from '@enduva/contracts';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { card, controlClass, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { type Nutrients, nutrientKeys } from './diary';
import { addCustomFood, editCustomFood } from './diary.functions';
import { writeErrorText } from './DiaryUi';
import { LabelScan } from './LabelScan';
import { nutrientRows, servingName } from './ui';
import { type Status, useWrite } from './write';

const servingUnits = ServingUnitSchema.options;
const text = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
const num = (value: string) => (value.trim() === '' ? null : Number(value.replace(',', '.')));

/** Creates a custom food, or edits `food`: name, brand, nutrients per 100 g or ml and its servings. */
export function CustomFoodForm({ userId, food }: Readonly<{ userId: string; food?: CustomFood }>) {
  const write = useWrite(
    ['diary', userId],
    food === undefined ? '/nutrition/custom-foods/new' : `/nutrition/custom-foods/${food.id}`,
  );
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [name, setName] = useState(food?.name ?? '');
  const [brand, setBrand] = useState(food?.brand ?? '');
  const [basis, setBasis] = useState<FoodBasis>(food?.basis ?? 'g');
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(nutrientKeys.map((key) => [key, text(food?.nutrients[key])])),
  );
  const [servings, setServings] = useState<{ unit: ServingUnit; grams: string }[]>(
    (food?.servings ?? []).map((s) => ({ unit: s.unit, grams: String(s.grams) })),
  );
  const [state, setState] = useState<Status>('idle');

  /** Pre-fills the form from a nutrition label photo (#472): every nutrient as read, unreadable ones empty. */
  function applyLabel(label: NutritionLabel) {
    if (label.name !== null) setName(label.name);
    if (label.brand !== null) setBrand(label.brand);
    if (label.basis !== null) setBasis(label.basis);
    setValues(Object.fromEntries(nutrientKeys.map((key) => [key, text(label.nutrients[key])])));
    const { serving } = label;
    if (serving !== null)
      setServings((current) =>
        [
          ...current.filter((s) => s.unit !== 'portion'),
          { unit: 'portion' as const, grams: String(serving.amount) },
        ].slice(-10),
      );
  }

  function payload() {
    const nutrients = Object.fromEntries(nutrientKeys.map((key) => [key, num(values[key] ?? '')])) as Nutrients;
    const parsedServings = servings.map((s) => ({ unit: s.unit, grams: num(s.grams) ?? Number.NaN }));
    const bad =
      name.trim() === '' ||
      Object.values(nutrients).some((v) => v !== null && (!Number.isFinite(v) || v < 0)) ||
      parsedServings.some((s) => !Number.isFinite(s.grams) || s.grams <= 0 || s.grams > 5000) ||
      new Set(parsedServings.map((s) => s.unit)).size !== parsedServings.length;
    if (bad) return undefined;
    return {
      name: name.trim().slice(0, 200),
      brand: brand.trim() === '' ? null : brand.trim().slice(0, 100),
      basis,
      nutrients,
      servings: parsedServings,
      origin: food?.origin ?? ('manual' as const),
    };
  }

  async function submit() {
    const data = payload();
    if (data === undefined) return setState({ error: m.custom_food_invalid() });
    setState('pending');
    const result = await write(
      food === undefined
        ? addCustomFood({ data: { userId, food: data } })
        : editCustomFood({ data: { userId, id: food.id, version: food.version, food: data } }),
    );
    if (result.ok) return void navigate({ to: '/nutrition/custom-foods' });
    setState({ error: writeErrorText(result.error) });
  }

  const field = 'flex flex-col gap-1 text-small font-semibold';
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <section aria-labelledby="custom-food-basics" className={`${card} grid gap-3 sm:grid-cols-3`}>
        <h2 id="custom-food-basics" className="text-lead font-bold sm:col-span-3">
          {m.custom_food_basics()}
        </h2>
        {food === undefined && <LabelScan userId={userId} onRead={applyLabel} />}
        <label className={field}>
          {m.custom_food_name()}
          <input
            required
            maxLength={200}
            value={name}
            className={controlClass}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className={field}>
          {m.custom_food_brand()}
          <input maxLength={100} value={brand} className={controlClass} onChange={(e) => setBrand(e.target.value)} />
        </label>
        <label className={field}>
          {m.custom_food_basis()}
          <select value={basis} className={selectControl} onChange={(e) => setBasis(e.target.value as FoodBasis)}>
            <option value="g">{m.food_nutrients()}</option>
            <option value="ml">{m.food_nutrients_ml()}</option>
          </select>
        </label>
      </section>
      <section aria-labelledby="custom-food-nutrients" className={`${card} grid gap-3 sm:grid-cols-3`}>
        <h2 id="custom-food-nutrients" className="text-lead font-bold sm:col-span-3">
          {basis === 'ml' ? m.food_nutrients_ml() : m.food_nutrients()}
        </h2>
        {nutrientRows.map(({ key, label, unit }) => (
          <label key={key} className={field}>
            {`${label()} (${unit})`}
            <input
              type="number"
              min={0}
              step="any"
              inputMode="decimal"
              value={values[key] ?? ''}
              className={controlClass}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          </label>
        ))}
      </section>
      <section aria-labelledby="custom-food-servings" className={`${card} flex flex-col gap-3`}>
        <h2 id="custom-food-servings" className="text-lead font-bold">
          {m.food_servings()}
        </h2>
        {servings.map((serving, index) => (
          <div key={index} className="flex flex-wrap items-end gap-3">
            <label className={field}>
              {m.custom_food_serving()}
              <select
                value={serving.unit}
                className={selectControl}
                onChange={(e) =>
                  setServings(servings.map((s, i) => (i === index ? { ...s, unit: e.target.value as ServingUnit } : s)))
                }
              >
                {servingUnits.map((unit) => (
                  <option key={unit} value={unit}>
                    {servingName[unit]()}
                  </option>
                ))}
              </select>
            </label>
            <label className={field}>
              {basis === 'ml' ? m.diary_unit_ml() : m.diary_unit_g()}
              <input
                type="number"
                min={0}
                step="any"
                required
                value={serving.grams}
                className={`${controlClass} w-28`}
                onChange={(e) =>
                  setServings(servings.map((s, i) => (i === index ? { ...s, grams: e.target.value } : s)))
                }
              />
            </label>
            <button
              type="button"
              className={`${secondaryButton} size-11 p-0`}
              aria-label={m.custom_food_serving_remove({ serving: servingName[serving.unit]() })}
              onClick={() => setServings(servings.filter((_, i) => i !== index))}
            >
              <Icon name="delete" size={18} />
            </button>
          </div>
        ))}
        {servings.length < 10 && (
          <div>
            <button
              type="button"
              className={`${secondaryButton} min-h-11 gap-2`}
              onClick={() => {
                const unit = servingUnits.find((u) => !servings.some((s) => s.unit === u)) ?? 'portion';
                setServings([...servings, { unit, grams: '' }]);
              }}
            >
              <Icon name="add" size={18} />
              {m.custom_food_serving_add()}
            </button>
          </div>
        )}
      </section>
      {typeof state === 'object' && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      <div>
        <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
          {m.diary_save()}
        </button>
      </div>
    </form>
  );
}
