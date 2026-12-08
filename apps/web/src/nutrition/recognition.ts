import type {
  AiRecognition,
  AiRecognitionItem,
  AiRecognitionMatch,
  DiaryEntryData,
  DiaryMeal,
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
