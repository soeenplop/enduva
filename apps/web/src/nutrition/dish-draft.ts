// The unsaved draft of a recipe or dish form (#663): kept in this browser so a reload or a closed tab doesn't lose it.
// One draft per account; saving or discarding it clears it, and only a form for the same target ever clears it.
import type { DishIngredient } from '@enduva/api-client';
import { type IngredientRow, toRows, type YieldDraft, yieldDraft } from './Dishes';

/** What a draft belongs to: a new recipe or dish, or the one with that id. */
export type DraftTarget = 'recipe:new' | 'dish:new' | `recipe:${string}` | `dish:${string}`;

export interface DishDraft {
  readonly target: DraftTarget;
  readonly name: string;
  readonly yield: YieldDraft;
  readonly ingredients: readonly { readonly base: DishIngredient; readonly amount: string }[];
}

const storageKey = (userId: string) => `enduva.dish-draft.${userId}`;

/** The draft as stored, built from a form's state (row keys are left out). */
export const toDraft = (
  target: DraftTarget,
  name: string,
  yieldValue: YieldDraft,
  rows: readonly IngredientRow[],
): DishDraft => ({
  target,
  name,
  yield: yieldValue,
  ingredients: rows.map(({ base, amount }) => ({ base, amount })),
});

/** A saved recipe or dish as a draft (nothing: an empty form), to tell an unchanged form from a draft. */
export const draftOf = (
  target: DraftTarget,
  saved?: Readonly<{
    name: string;
    servings?: number | null;
    totalGrams?: number | null;
    ingredients: readonly DishIngredient[];
  }>,
): DishDraft =>
  toDraft(target, saved?.name ?? '', yieldDraft(saved?.servings, saved?.totalGrams), toRows(saved?.ingredients ?? []));

/** The draft's ingredients as editable rows, each with its typed amount. */
export const draftRows = (draft: DishDraft): IngredientRow[] =>
  toRows(draft.ingredients.map((i) => i.base)).map((row, index) => ({
    ...row,
    amount: draft.ingredients[index]!.amount,
  }));

/** The account's draft for `target` in this browser, if any. */
export function loadDishDraft(userId: string, target: DraftTarget): DishDraft | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null') as Partial<DishDraft> | null;
    if (
      value?.target !== target ||
      typeof value.name !== 'string' ||
      typeof value.yield !== 'object' ||
      !Array.isArray(value.ingredients)
    )
      return undefined;
    return value as DishDraft;
  } catch {
    return undefined;
  }
}

/** Keeps the draft, replacing the account's earlier one. Without storage it lives only as long as the page. */
export function storeDishDraft(userId: string, draft: DishDraft): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(draft));
  } catch {
    // Private mode or full storage: the draft stays in memory.
  }
}

/** Drops the account's draft if it belongs to `target`; a draft of another recipe or dish stays. */
export function clearDishDraft(userId: string, target: DraftTarget): void {
  try {
    if (loadDishDraft(userId, target) !== undefined) localStorage.removeItem(storageKey(userId));
  } catch {
    // Nothing stored.
  }
}
