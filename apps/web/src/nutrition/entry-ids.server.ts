import { createHash } from 'node:crypto';

import type { DiaryEntryData, DiaryMeal, DishData, DishIngredient, RecipeData } from '@enduva/contracts';
import { portionAmount } from '@enduva/domain';

// Deterministic ids for the diary entries of an AI meal recognition (task 3.8c): the same user's recognised item always
// maps to the same entry id, so writing it again (a retry after a lost answer or a reload) meets the entry written
// before instead of creating a second one.

/** Namespace of these ids (a random v4 UUID, fixed). */
const NAMESPACE = 'b6f1b0c2-3f4e-4d8a-9c1e-5a7d2e8f9b30';

/** An RFC 9562 version 5 UUID: SHA-1 of the namespace and the name. */
export function uuidV5(name: string, namespace: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The ids of a recognised item's diary entry. The entry id is the same on every attempt of the same user (item ids are
 * stable within the recognition's current items; the refined items replace the first ones, so `refined` counts), so a
 * second write meets the first entry. The mutation id belongs to one attempt (`attempt`, chosen by the page): the page
 * reuses it only while the outcome is unknown (a lost answer), so the push answers the stored result; after a definite
 * answer it starts a new attempt, so a rejection isn't replayed once the cause is fixed.
 */
export function recognitionEntryIds(
  userId: string,
  recognitionId: string,
  refined: boolean,
  itemId: string,
  attempt: string,
) {
  const entityId = recognitionEntityId(userId, recognitionId, refined, itemId);
  return { entityId, mutationId: uuidV5(`${attempt}:${entityId}`, NAMESPACE) };
}

/** The entity id alone of `recognitionEntryIds`: the same on every attempt. */
export const recognitionEntityId = (userId: string, recognitionId: string, refined: boolean, key: string): string =>
  uuidV5(`${userId}:${recognitionId}:${refined ? 'refined' : 'first'}:${key}`, NAMESPACE);

/** A reviewed recognised dish, as the page sends it. */
export interface DishToSave {
  readonly dishId: string;
  readonly name: string;
  /** The share eaten, in (0, 1]. */
  readonly fraction: number;
  /** Also keep it as a new recipe, which the dish links to. */
  readonly recipe: boolean;
  readonly ingredients: readonly DishIngredient[];
}

/** The sync push mutations of a recognised dish, without their ids. */
type DishMutation =
  | { readonly entity: 'recipe'; readonly key: string; readonly payload: RecipeData }
  | { readonly entity: 'dish'; readonly key: string; readonly payload: DishData }
  | { readonly entity: 'diary_entry'; readonly key: string; readonly payload: DiaryEntryData };

/**
 * What confirming a recognised dish writes (#612), in push order: the recipe if asked, the dish cooked on the day, and
 * the diary entry of the share eaten (the rest stays as leftovers). Each mutation has a `key` within the recognition,
 * from which the ids are derived like an item's (`recognitionEntryIds`), so the dish is written once however often the
 * page retries. The recipe's id comes from its key too, so the dish can link to it in the same push.
 */
export function dishMutations(
  ids: (key: string) => { readonly entityId: string },
  target: { readonly date: string; readonly meal: DiaryMeal },
  source: DiaryEntryData['source'],
  dish: DishToSave,
): DishMutation[] {
  const recipeId = dish.recipe ? ids(recipeKey(dish.dishId)).entityId : null;
  const batch = { name: dish.name, ingredients: [...dish.ingredients], servings: null, totalGrams: null };
  const portion = portionAmount(batch, dish.fraction);
  const grams = portion.grams !== null && portion.grams > 0 && portion.grams <= 10_000 ? portion.grams : null;
  const dishKey = `dish:${dish.dishId}`;
  return [
    ...(dish.recipe ? [{ entity: 'recipe' as const, key: recipeKey(dish.dishId), payload: batch }] : []),
    {
      entity: 'dish',
      key: dishKey,
      payload: { ...batch, recipeId, cookedOn: target.date, finished: false },
    },
    {
      entity: 'diary_entry',
      key: `dish:${dish.dishId}:entry`,
      payload: {
        ...target,
        foodSource: null,
        foodRef: null,
        name: dish.name,
        amount: grams,
        amountUnit: grams === null ? null : 'g',
        servingUnit: null,
        servingCount: null,
        nutrients: portion.nutrients,
        source,
        dishId: ids(dishKey).entityId,
        dishFraction: dish.fraction,
      },
    },
  ];
}

/** The key of a recognised dish's recipe: its id is derived from the dish's, so every save meets the same recipe. */
export const recipeKey = (dishId: string): string => `dish:${dishId}:recipe`;

/** What a push of a recognition's entries did: the items now in the diary, and why the others aren't. */
export interface SaveOutcome {
  readonly saved: readonly string[];
  readonly error: 'consent_required' | 'failed' | null;
}

/**
 * Reads the push results (one per mutation, in order; `owners` names the item, or `dish:<id>`, each mutation belongs
 * to). `applied` (also as a duplicate of an earlier delivery) and `conflict` (the id exists: written before) both mean
 * the row is there; an owner is saved when all its mutations are.
 */
export function saveOutcome(
  owners: readonly string[],
  results: readonly { readonly status: string; readonly reason?: string | null }[],
): SaveOutcome {
  const done = (index: number) => ['applied', 'conflict'].includes(results[index]?.status ?? '');
  const unique = [...new Set(owners)];
  const saved = unique.filter((owner) => owners.every((other, index) => other !== owner || done(index)));
  if (saved.length === unique.length) return { saved, error: null };
  const consent = results.some((result) => result.status === 'rejected' && result.reason === 'consent_required');
  return { saved, error: consent ? 'consent_required' : 'failed' };
}
