import type { CoachCard, CoachMessage, CoachThread } from '@enduva/api-client';
import { formatClock } from '../activities/format';
import { m } from '../paraglide/messages.js';
import { setKindName } from '../strength/labels';
import { formatKg } from '../strength/workout-summary';
import type { CoachError, CoachOutcome } from './coach.functions';

// The coach chat page's state (#86): what to show for the thread, which cards this build can render, and where a
// card links to. Card kinds grow phase by phase (ADR-0011); a kind this build doesn't know is skipped.

export type CoachThreadView =
  | { kind: 'hidden' }
  | { kind: 'health_consent_required' }
  | { kind: 'error' }
  | { kind: 'thread'; availability: string; nutrition: boolean; messages: readonly CoachMessage[] };

export function coachThreadView(outcome: CoachOutcome<CoachThread> | undefined): CoachThreadView {
  if (outcome === undefined) return { kind: 'hidden' };
  if (!outcome.ok) {
    if (outcome.error === 'signed_out' || outcome.error === 'account_changed') return { kind: 'hidden' };
    if (outcome.error === 'consent_required') return { kind: 'health_consent_required' };
    return { kind: 'error' };
  }
  const { availability, nutrition, messages } = outcome.data;
  return { kind: 'thread', availability, nutrition, messages };
}

/** A card this build can render: a known kind with its payload. */
export type KnownCard =
  | (CoachCard & { kind: 'meal'; meal: NonNullable<CoachCard['meal']> })
  | (CoachCard & { kind: 'recipe'; recipe: NonNullable<CoachCard['recipe']> })
  | (CoachCard & { kind: 'dish'; dish: NonNullable<CoachCard['dish']> })
  | (CoachCard & { kind: 'workout'; workout: NonNullable<CoachCard['workout']> })
  | (CoachCard & { kind: 'routine'; routine: NonNullable<CoachCard['routine']> });

export function knownCard(card: CoachCard): KnownCard | undefined {
  if (card.kind === 'meal' && card.meal !== undefined) return card as KnownCard;
  if (card.kind === 'recipe' && card.recipe !== undefined) return card as KnownCard;
  if (card.kind === 'dish' && card.dish !== undefined) return card as KnownCard;
  if (card.kind === 'workout' && card.workout !== undefined) return card as KnownCard;
  if (card.kind === 'routine' && card.routine !== undefined) return card as KnownCard;
  return undefined;
}

export type CardLink =
  | { to: '/nutrition'; search: { date: string } }
  | { to: '/nutrition/recipes/$recipeId'; params: { recipeId: string } }
  | { to: '/nutrition/dishes/$dishId'; params: { dishId: string } }
  | { to: '/strength/workouts/$workoutId'; params: { workoutId: string } }
  | { to: '/strength/routines/$routineId'; params: { routineId: string } };

/** Where a card links to: the meal's diary day, or the object itself. A removed object has no page left. */
export function cardLink(card: KnownCard): CardLink | undefined {
  if (card.kind === 'meal') return { to: '/nutrition', search: { date: card.meal.date } };
  // Undoing a creation removes the object; undoing a deletion brings it back.
  if (card.undoneAt === undefined ? card.action === 'deleted' : card.action === 'created') return undefined;
  if (card.kind === 'recipe') return { to: '/nutrition/recipes/$recipeId', params: { recipeId: card.recipe.recipeId } };
  if (card.kind === 'workout')
    return { to: '/strength/workouts/$workoutId', params: { workoutId: card.workout.workoutId } };
  if (card.kind === 'routine')
    return { to: '/strength/routines/$routineId', params: { routineId: card.routine.routineId } };
  return { to: '/nutrition/dishes/$dishId', params: { dishId: card.dish.dishId } };
}

/** A share of a dish as a percentage, e.g. 0.75 → "75 %". */
export const formatShare = (fraction: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(fraction);

/** A short time, e.g. a rest or a timed set: "45 s", from 100 s on "2:30 min". */
export const formatSeconds = (seconds: number) =>
  seconds < 100 ? `${Math.round(seconds)} s` : `${formatClock(seconds)} min`;

type SetGroup = NonNullable<CoachCard['workout']>['exercises'][number]['sets'][number] & {
  repsMax?: number | null;
};

/** Equal sets in a line, e.g. "3 × 8–10 · 80 kg" or "1 × 5 · 40 kg · Warm-up". */
export function formatSets(set: SetGroup, locale: string): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const reps =
    set.reps === null
      ? null
      : set.repsMax == null || set.repsMax <= set.reps
        ? number.format(set.reps)
        : `${number.format(set.reps)}–${number.format(set.repsMax)}`;
  const measures = [
    reps,
    set.distanceM === null ? null : `${number.format(set.distanceM)} m`,
    set.durationS === null ? null : formatSeconds(set.durationS),
  ].filter((v) => v !== null);
  const [first, ...rest] = measures;
  return [
    first === undefined ? m.coach_card_sets({ count: set.count }) : `${set.count} × ${first}`,
    ...rest,
    ...(set.weightKg === null || set.weightKg === 0 ? [] : [formatKg(set.weightKg, locale)]),
    ...(set.kind === 'normal' ? [] : [setKindName[set.kind as keyof typeof setKindName]?.() ?? set.kind]),
  ].join(' · ');
}

/** Replaces a card in the thread, e.g. after an undo. */
export const withCard = (messages: readonly CoachMessage[], card: CoachCard): CoachMessage[] =>
  messages.map((message) => ({ ...message, cards: message.cards.map((c) => (c.id === card.id ? card : c)) }));

/** The errors a send can show; signing out and another account reload the page instead. */
export const sendErrors: readonly CoachError[] = [
  'ai_consent_required',
  'consent_required',
  'quota_exceeded',
  'busy',
  'not_configured',
  'invalid',
  'unavailable',
];
