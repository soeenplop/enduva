// The recipe form's unsaved draft (#663): kept in this browser so a reload or a closed tab doesn't lose it. One draft
// per account; saving or discarding it clears it.
import type { DishIngredient } from '@enduva/api-client';
import { type IngredientRow, toRows, type YieldDraft } from './Dishes';

export interface RecipeDraft {
  /** The recipe being edited, or null for a new one. */
  readonly recipeId: string | null;
  readonly name: string;
  readonly yield: YieldDraft;
  readonly ingredients: readonly { readonly base: DishIngredient; readonly amount: string }[];
}

const storageKey = (userId: string) => `enduva.recipe-draft.${userId}`;

/** The draft as stored, built from the form's state (row keys are left out). */
export const toDraft = (
  recipeId: string | null,
  name: string,
  yieldValue: YieldDraft,
  rows: readonly IngredientRow[],
): RecipeDraft => ({
  recipeId,
  name,
  yield: yieldValue,
  ingredients: rows.map(({ base, amount }) => ({ base, amount })),
});

/** The draft's ingredients as editable rows, each with its typed amount. */
export const draftRows = (draft: RecipeDraft): IngredientRow[] =>
  toRows(draft.ingredients.map((i) => i.base)).map((row, index) => ({
    ...row,
    amount: draft.ingredients[index]!.amount,
  }));

/** The account's draft for `recipeId` (null: a new recipe) in this browser, if any. */
export function loadRecipeDraft(userId: string, recipeId: string | null): RecipeDraft | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(userId)) ?? 'null') as Partial<RecipeDraft> | null;
    if (
      value?.recipeId !== recipeId ||
      typeof value.name !== 'string' ||
      typeof value.yield !== 'object' ||
      !Array.isArray(value.ingredients)
    )
      return undefined;
    return value as RecipeDraft;
  } catch {
    return undefined;
  }
}

/** Keeps the draft (undefined: drops it). Without storage it lives only as long as the page. */
export function storeRecipeDraft(userId: string, draft: RecipeDraft | undefined): void {
  try {
    if (draft === undefined) localStorage.removeItem(storageKey(userId));
    else localStorage.setItem(storageKey(userId), JSON.stringify(draft));
  } catch {
    // Private mode or full storage: the draft stays in memory.
  }
}
