import type { DiaryEntry, DiaryMeal } from '@enduva/api-client';
import {
  COMBINE_MAX_ENTRIES,
  COMBINE_MIN_ENTRIES,
  DISH_TITLE_MAX_LENGTH,
  fallbackDishTitle,
  isCombinable,
} from '@enduva/domain';
import { useEffect, useState } from 'react';
import { card, controlClass, primaryButton, secondaryButton, selectControl } from '../components/form';
import { m } from '../paraglide/messages.js';
import { meals } from './diary';
import { combineEntries, dishTitle } from './dishes.functions';
import { kcal, mealName, writeErrorText } from './DiaryUi';
import { useWrite } from './write';

// Combining logged foods into a dish afterwards (#675): the diary's select mode picks two or more entries of the day,
// the AI (or the first food names) suggests the dish's name, and one entry of the new dish replaces them, so the day's
// totals stay the same.

/** Whether the entry can be picked: a food or a named amount, not a dish portion. */
export const canCombine = (entry: DiaryEntry) =>
  isCombinable({
    foodSource: entry.foodSource ?? null,
    foodRef: entry.foodRef ?? null,
    name: entry.name ?? null,
    amount: entry.amount ?? null,
    amountUnit: entry.amountUnit ?? null,
    nutrients: entry.nutrients,
    dishId: entry.dishId ?? null,
  });

/** The select mode's state: whether it is on, whether the picked entries are being named, and their ids. */
export interface Selection {
  readonly active: boolean;
  /** The naming step: the picks are fixed until the user goes back. */
  readonly naming: boolean;
  readonly ids: ReadonlySet<string>;
}

export const noSelection: Selection = { active: false, naming: false, ids: new Set() };

/** The selection with the entry picked or unpicked; unchanged during the naming step. */
export const toggled = (selection: Selection, id: string): Selection => {
  if (selection.naming) return selection;
  const ids = new Set(selection.ids);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { ...selection, ids };
};

/** The bar above the meals: start or leave the select mode, and name and save the dish once enough are picked. */
export function CombineBar({
  userId,
  date,
  entries,
  selection,
  onChange,
}: Readonly<{
  userId: string;
  date: string;
  entries: readonly DiaryEntry[];
  selection: Selection;
  onChange: (selection: Selection) => void;
}>) {
  const combinable = entries.filter(canCombine);
  if (combinable.length < COMBINE_MIN_ENTRIES && !selection.active) return null;
  if (!selection.active)
    return (
      <div className="flex justify-end">
        <button
          type="button"
          className={`${secondaryButton} min-h-11`}
          onClick={() => onChange({ active: true, naming: false, ids: new Set() })}
        >
          {m.diary_combine_start()}
        </button>
      </div>
    );
  // In the diary's order, so the dish lists them as they were eaten.
  const picked = combinable.filter((e) => selection.ids.has(e.id));
  const enough = picked.length >= COMBINE_MIN_ENTRIES && picked.length <= COMBINE_MAX_ENTRIES;
  const leave = () => onChange(noSelection);
  const setNaming = (naming: boolean) => onChange({ ...selection, naming });
  return (
    <section aria-labelledby="combine-title" className={`${card} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="combine-title" className="text-lead font-bold">
          {m.diary_combine_title()}
        </h2>
        <span className="text-small text-muted" aria-live="polite">
          {m.diary_combine_selected({ count: picked.length })}
        </span>
      </div>
      {selection.naming && enough ? (
        <NameForm userId={userId} date={date} picked={picked} onDone={leave} onBack={() => setNaming(false)} />
      ) : (
        <>
          <p className="text-small text-muted">{m.diary_combine_hint()}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={`${primaryButton} min-h-11`}
              disabled={!enough}
              onClick={() => setNaming(true)}
            >
              {m.diary_combine_action()}
            </button>
            <button type="button" className={`${secondaryButton} min-h-11`} onClick={leave}>
              {m.diary_combine_cancel()}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Whether the naming form can save: not while saving, and only with a name that isn't blank. */
export const canSaveDish = (pending: boolean, name: string | undefined) => !pending && (name ?? '').trim() !== '';

function NameForm({
  userId,
  date,
  picked,
  onDone,
  onBack,
}: Readonly<{
  userId: string;
  date: string;
  picked: readonly DiaryEntry[];
  onDone: () => void;
  onBack: () => void;
}>) {
  const write = useWrite(['diary', userId], `/nutrition?date=${date}`);
  const names = picked.map((e) => e.name ?? '');
  const [name, setName] = useState<string>();
  const [meal, setMeal] = useState<DiaryMeal>(picked[0]!.meal);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [suggesting, setSuggesting] = useState(true);
  // The names as one value: the form asks once per selection.
  const namesKey = JSON.stringify(names);

  // One suggestion when the form opens; the user's own typing wins over a late answer.
  useEffect(() => {
    let current = true;
    const asked = JSON.parse(namesKey) as string[];
    void dishTitle({ data: { userId, request: { names: asked } } })
      .catch(() => undefined)
      .then((outcome) => {
        if (!current) return;
        const title = outcome?.ok === true ? outcome.data.title : fallbackDishTitle(asked);
        setName((typed) => typed ?? title);
        setSuggesting(false);
      });
    return () => {
      current = false;
    };
  }, [namesKey, userId]);

  const trimmed = (name ?? '').trim();
  const sum = picked.reduce((total, e) => total + (e.nutrients.energyKcal ?? 0), 0);
  const ready = canSaveDish(pending, name);
  async function save() {
    // Enter submits the form even while the button is disabled.
    if (!ready) return;
    setPending(true);
    const result = await write(
      combineEntries({
        data: {
          userId,
          request: { entries: picked.map((e) => ({ id: e.id, version: e.version })), name: trimmed, meal },
        },
      }),
    );
    setPending(false);
    if (result.ok) onDone();
    else setError(writeErrorText(result.error));
  }
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="text-small text-muted">{m.diary_combine_foods({ names: names.join(', '), kcal: kcal(sum) })}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
          {m.diary_combine_name()}
          <input
            name="name"
            value={name ?? ''}
            maxLength={DISH_TITLE_MAX_LENGTH}
            required
            placeholder={suggesting ? m.diary_combine_suggesting() : undefined}
            className={controlClass}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.diary_combine_meal()}
          <select value={meal} className={selectControl} onChange={(event) => setMeal(event.target.value as DiaryMeal)}>
            {meals.map((value) => (
              <option key={value} value={value}>
                {mealName[value]()}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-small text-muted">{m.diary_combine_name_hint()}</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={`${primaryButton} min-h-11`} disabled={!ready}>
          {m.diary_combine_save()}
        </button>
        <button type="button" className={`${secondaryButton} min-h-11`} onClick={onBack}>
          {m.diary_combine_back()}
        </button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
