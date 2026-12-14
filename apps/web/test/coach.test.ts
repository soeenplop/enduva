import type { CoachCard, CoachMessage } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import {
  cardLink,
  coachThreadView,
  formatSeconds,
  formatSets,
  formatShare,
  knownCard,
  withCard,
} from '../src/ai/coach';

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

const workout = (fields: Partial<CoachCard> = {}): CoachCard => ({
  id: '00000000-0000-4000-8000-000000000003',
  kind: 'workout',
  action: 'created',
  workout: {
    workoutId: '00000000-0000-4000-8000-0000000000c1',
    title: 'Push',
    date: '2026-12-13',
    durationMin: 45,
    volumeKg: 1920,
    rpe: null,
    exercises: [],
  },
  ...fields,
});
const sets = { count: 3, kind: 'normal', reps: 8, weightKg: 80, durationS: null, distanceM: null };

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
    expect(knownCard(workout())).toBeDefined();
    expect(knownCard({ id: meal.id, kind: 'routine', action: 'created' })).toBeUndefined();
    expect(knownCard({ id: meal.id, kind: 'planWeek', action: 'created' })).toBeUndefined();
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

  it('links a workout while it exists: not once removed, again once its removal is undone', () => {
    const link = {
      to: '/strength/workouts/$workoutId',
      params: { workoutId: '00000000-0000-4000-8000-0000000000c1' },
    };
    const undoneAt = '2026-12-13T10:00:00Z';
    expect(cardLink(knownCard(workout())!)).toEqual(link);
    expect(cardLink(knownCard(workout({ undoneAt }))!)).toBeUndefined();
    expect(cardLink(knownCard(workout({ action: 'deleted' }))!)).toBeUndefined();
    expect(cardLink(knownCard(workout({ action: 'deleted', undoneAt }))!)).toEqual(link);
  });

  it('writes equal sets in a line', () => {
    expect(formatSets(sets, 'de')).toBe('3 × 8 · 80 kg');
    expect(formatSets({ ...sets, repsMax: 12, weightKg: 82.5 }, 'de')).toBe('3 × 8–12 · 82,5 kg');
    expect(formatSets({ ...sets, count: 1, kind: 'warmup', weightKg: 0 }, 'en')).toBe('1 × 8 · Warm-up');
    expect(formatSets({ ...sets, reps: null, weightKg: null, durationS: 45 }, 'en')).toBe('3 × 45 s');
    expect(formatSets({ ...sets, reps: null, weightKg: null }, 'en')).toBe('3 sets');
    expect(formatSeconds(150)).toBe('2:30 min');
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
