import type { CoachCard, CoachMessage, CoachThread } from '@enduva/api-client';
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
  | (CoachCard & { kind: 'dish'; dish: NonNullable<CoachCard['dish']> });

export function knownCard(card: CoachCard): KnownCard | undefined {
  if (card.kind === 'meal' && card.meal !== undefined) return card as KnownCard;
  if (card.kind === 'recipe' && card.recipe !== undefined) return card as KnownCard;
  if (card.kind === 'dish' && card.dish !== undefined) return card as KnownCard;
  return undefined;
}

export type CardLink =
  | { to: '/nutrition'; search: { date: string } }
  | { to: '/nutrition/recipes/$recipeId'; params: { recipeId: string } }
  | { to: '/nutrition/dishes/$dishId'; params: { dishId: string } };

/** Where a card links to: the meal's diary day, or the recipe or dish. A removed object has no page left. */
export function cardLink(card: KnownCard): CardLink | undefined {
  if (card.kind === 'meal') return { to: '/nutrition', search: { date: card.meal.date } };
  const removed = (card.action === 'created' && card.undoneAt !== undefined) || card.action === 'deleted';
  if (removed) return undefined;
  if (card.kind === 'recipe') return { to: '/nutrition/recipes/$recipeId', params: { recipeId: card.recipe.recipeId } };
  return { to: '/nutrition/dishes/$dishId', params: { dishId: card.dish.dishId } };
}

/** A share of a dish as a percentage, e.g. 0.75 → "75 %". */
export const formatShare = (fraction: number, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(fraction);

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
