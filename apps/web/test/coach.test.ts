import type { CoachCard, CoachMessage } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { cardLink, coachThreadView, formatShare, knownCard, withCard } from '../src/ai/coach';

const macros = { energyKcal: 350, protein: 12, carbohydrate: 55, fat: 8 };
const meal: CoachCard = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'meal',
  action: 'created',
  meal: { date: '2026-12-13', meal: 'breakfast', items: [], totals: macros },
};
const recipe = (fields: Partial<CoachCard> = {}): CoachCard => ({
  id: '00000000-0000-4000-8000-000000000002',
  kind: 'recipe',
  action: 'created',
  recipe: {
    recipeId: '00000000-0000-4000-8000-0000000000a1',
    name: 'Chili',
    servings: 4,
    totalGrams: null,
    ingredients: [],
    nutrients: macros,
  },
  ...fields,
});

describe('coach chat state', () => {
  it('hides the thread until it is readable and names a missing health consent', () => {
    expect(coachThreadView(undefined)).toEqual({ kind: 'hidden' });
    expect(coachThreadView({ ok: false, error: 'signed_out' })).toEqual({ kind: 'hidden' });
    expect(coachThreadView({ ok: false, error: 'consent_required' })).toEqual({ kind: 'health_consent_required' });
    expect(coachThreadView({ ok: false, error: 'unavailable' })).toEqual({ kind: 'error' });
    expect(coachThreadView({ ok: true, data: { availability: 'available', nutrition: true, messages: [] } })).toEqual({
      kind: 'thread',
      availability: 'available',
      nutrition: true,
      messages: [],
    });
  });

  it('renders only the card kinds it knows, with their payload', () => {
    expect(knownCard(meal)).toBe(meal);
    expect(knownCard({ id: meal.id, kind: 'meal', action: 'created' })).toBeUndefined();
    // A kind of a later phase is skipped, not an error.
    expect(knownCard({ id: meal.id, kind: 'workout', action: 'created' })).toBeUndefined();
  });

  it('links a meal to its day and an existing recipe or dish to its page', () => {
    expect(cardLink(knownCard(meal)!)).toEqual({ to: '/nutrition', search: { date: '2026-12-13' } });
    expect(cardLink(knownCard(recipe())!)).toEqual({
      to: '/nutrition/recipes/$recipeId',
      params: { recipeId: '00000000-0000-4000-8000-0000000000a1' },
    });
    // An undone creation has no page left.
    expect(cardLink(knownCard(recipe({ undoneAt: '2026-12-13T10:00:00Z' }))!)).toBeUndefined();
  });

  it('replaces an undone card in its message', () => {
    const message: CoachMessage = {
      id: '00000000-0000-4000-8000-0000000000b1',
      role: 'assistant',
      text: 'Done.',
      cards: [meal],
      createdAt: '2026-12-13T10:00:00Z',
    };
    const undone = { ...meal, undoneAt: '2026-12-13T10:01:00Z' };
    expect(withCard([message], undone)[0]!.cards).toEqual([undone]);
    expect(formatShare(0.75, 'en')).toBe('75%');
  });
});
