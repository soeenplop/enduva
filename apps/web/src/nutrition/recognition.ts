import type {
  AiRecognition,
  AiRecognitionDish,
  AiRecognitionItem,
  AiRecognitionMatch,
  DiaryEntryData,
  DiaryMeal,
  DishIngredient,
} from '@enduva/api-client';
import { isDay, type LoggableFood, meals, type Nutrients, scaleNutrients, snapshot } from './diary';

// The review step of an AI meal recognition (task 3.8c): per recognised item the user picks one of its catalog matches
// or the AI's own estimate and sets the amount; confirming turns each kept item into a diary entry. Nothing is saved
// before that.

/** A catalog match (`bls`, `off` or `custom`), or the item's own AI estimate. */
export type Choice = number | 'estimate';

export interface ItemDraft {
  readonly id: string;
  readonly choice: Choice;
  /** The amount field's text, in g (ml for a liquid food). */
  readonly amount: string;
  readonly kept: boolean;
}

/** The item's catalog matches, without the `ai_estimate` stand-in (the estimate is always its own choice). */
export const catalogMatches = (item: AiRecognitionItem): readonly AiRecognitionMatch[] =>
  item.matches.filter((match) => match.source !== 'ai_estimate');

/** The best catalog match if there is one, else the estimate, at the estimated amount. */
export const initialDrafts = (items: readonly AiRecognitionItem[]): ItemDraft[] =>
  items.map((item) => ({
    id: item.id,
    choice: catalogMatches(item).length > 0 ? 0 : 'estimate',
    amount: String(Math.round(item.grams)),
    kept: true,
  }));

/** The amount as a number, or undefined if it isn't one a diary entry takes. */
export function parseAmount(text: string): number | undefined {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value > 0 && value <= 10_000 ? value : undefined;
}

/** The AI estimate scaled from the estimated grams to `amount`. */
export const estimateNutrients = (item: AiRecognitionItem, amount: number): Nutrients =>
  scaleNutrients(item.nutrients, amount / item.grams);

/** The kcal of a choice at `amount`, for the review list; null if unknown. */
export function choiceKcal(item: AiRecognitionItem, choice: Choice, amount: number): number | null {
  if (choice === 'estimate') return estimateNutrients(item, amount).energyKcal;
  const kcal = catalogMatches(item)[choice]?.energyKcal ?? null;
  return kcal === null ? null : Math.round(kcal * amount) / 100;
}

/** The diary entry of a reviewed item: the chosen food (`food`, its full values) or a named entry with the estimate. */
export function entryFor(
  target: { readonly date: string; readonly meal: DiaryMeal },
  recognition: Pick<AiRecognition, 'source'>,
  item: AiRecognitionItem,
  amount: number,
  food: LoggableFood | 'estimate',
): DiaryEntryData {
  const common = { ...target, servingUnit: null, servingCount: null, source: recognition.source };
  if (food === 'estimate')
    return {
      ...common,
      foodSource: null,
      foodRef: null,
      name: item.name.slice(0, 200),
      amount,
      amountUnit: 'g',
      nutrients: estimateNutrients(item, amount),
    };
  return {
    ...common,
    foodSource: food.source,
    foodRef: food.ref,
    name: food.name,
    amount,
    amountUnit: food.basis,
    nutrients: snapshot(food.nutrients, amount),
  };
}

// Dishes (#612): a recognised dish groups some of the items, its ingredients with the whole dish's amounts. Confirming
// writes the dish (and, if asked, a recipe of it) and a diary entry with the share eaten, the whole dish by default.

/** A recognised dish under review: the share eaten in percent (the field's text), and whether to keep it as a recipe. */
export interface DishDraft {
  readonly id: string;
  readonly share: string;
  readonly recipe: boolean;
}

export const initialDishDrafts = (dishes: readonly AiRecognitionDish[]): DishDraft[] =>
  dishes.map((dish) => ({ id: dish.id, share: String(Math.round((dish.eatenFraction ?? 1) * 100)), recipe: false }));

/** The share eaten as a fraction in (0, 1], from the percent field; undefined if it isn't one. */
export function parseShare(text: string): number | undefined {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() !== '' && Number.isFinite(value) && value > 0 && value <= 100 ? value / 100 : undefined;
}

/** The recognition's dishes, each with its items in order, and the items in no dish. */
export function groupItems(recognition: Pick<AiRecognition, 'items' | 'dishes'>): {
  readonly dishes: readonly { readonly dish: AiRecognitionDish; readonly items: readonly AiRecognitionItem[] }[];
  readonly loose: readonly AiRecognitionItem[];
} {
  const byId = new Map(recognition.items.map((item) => [item.id, item]));
  const dishes = (recognition.dishes ?? []).map((dish) => ({
    dish,
    items: dish.itemIds.flatMap((id) => byId.get(id) ?? []),
  }));
  const inDish = new Set(dishes.flatMap(({ items }) => items.map((item) => item.id)));
  return { dishes, loose: recognition.items.filter((item) => !inDish.has(item.id)) };
}

/** A reviewed ingredient as a dish keeps it: the chosen food (or the estimate) at the whole dish's amount. */
export function ingredientFor(
  recognition: Pick<AiRecognition, 'source'>,
  item: AiRecognitionItem,
  amount: number,
  food: LoggableFood | 'estimate',
): DishIngredient {
  // The entry's date and meal don't matter here: only the food, the amount and its snapshot are kept.
  const entry = entryFor({ date: '2000-01-01', meal: 'snack' }, recognition, item, amount, food);
  return {
    foodSource: entry.foodSource ?? null,
    foodRef: entry.foodRef ?? null,
    name: entry.name ?? item.name.slice(0, 200),
    amount,
    amountUnit: entry.amountUnit ?? 'g',
    nutrients: entry.nutrients,
  };
}

/** Which step the page shows for a recognition. */
export type Step = 'working' | 'questions' | 'review' | 'failed';

export function stepOf(recognition: AiRecognition, skippedQuestions: boolean): Step {
  if (recognition.status === 'pending') return 'working';
  // `awaiting_upload` on a reload: the upload never finished, start again.
  if (recognition.status !== 'ready') return 'failed';
  if (recognition.questions.length > 0 && !recognition.refined && recognition.answerable && !skippedQuestions)
    return 'questions';
  return 'review';
}

/** Where a recognition's entries go: fixed before its first write, so retries and reloads keep it. */
export interface Destination {
  readonly date: string;
  readonly meal: DiaryMeal;
}

const destinationKey = (recognitionId: string) => `enduva.recognition.${recognitionId}.destination`;

/** The destination stored for a recognition in this browser, if any (storage may be unavailable). */
export function storedDestination(recognitionId: string): Destination | undefined {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage.getItem(destinationKey(recognitionId)) ?? 'null');
    if (typeof value !== 'object' || value === null) return undefined;
    const { date, meal } = value as Record<string, unknown>;
    return isDay(date) && typeof meal === 'string' && (meals as readonly string[]).includes(meal)
      ? { date, meal: meal as DiaryMeal }
      : undefined;
  } catch {
    return undefined;
  }
}

export function storeDestination(recognitionId: string, destination: Destination): void {
  try {
    globalThis.localStorage.setItem(destinationKey(recognitionId), JSON.stringify(destination));
  } catch {
    // Without storage the destination holds while the page stays open.
  }
}
