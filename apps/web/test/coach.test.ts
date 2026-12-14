import type { CoachCard, CoachMessage, CoachPlanSession } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import {
  cardLink,
  coachThreadView,
  formatSeconds,
  formatSets,
  formatShare,
  knownCard,
  sessionState,
  withCard,
} from '../src/ai/coach';
import { sessionName, targetLine } from '../src/plan/session';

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
const plan = (fields: Partial<CoachCard> = {}, status = 'active', startDate = '2999-01-02'): CoachCard => ({
  id: '00000000-0000-4000-8000-000000000004',
  kind: 'plan',
  action: 'created',
  plan: {
    planId: '00000000-0000-4000-8000-0000000000d1',
    name: '10K',
    status,
    startDate,
    endDate: '2999-02-01',
    sessionCount: 0,
    weeks: [],
    sessions: [],
  },
  ...fields,
});
const session = (fields: Partial<CoachPlanSession> = {}): CoachPlanSession => ({
  sessionId: '00000000-0000-4000-8000-0000000000e1',
  date: '2026-12-20',
  movedFrom: null,
  kind: 'endurance',
  sport: 'run',
  title: null,
  durationS: 2700,
  distanceM: 8000,
  zone: 2,
  status: 'planned',
  change: 'changed',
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
    // A kind this build doesn't know is skipped, not an error.
    expect(knownCard(workout())).toBeDefined();
    expect(knownCard({ id: meal.id, kind: 'routine', action: 'created' })).toBeUndefined();
    expect(knownCard(plan())).toBeDefined();
    expect(knownCard({ id: meal.id, kind: 'planWeek', action: 'created' })).toBeUndefined();
  });

  it('links plans and sessions to the calendar and an activity to its page', () => {
    expect(cardLink(knownCard(plan())!)).toEqual({ to: '/plan', search: { week: '2998-12-31' } });
    // One that runs already opens on this week; the calendar doesn't show an archived one.
    expect(cardLink(knownCard(plan({}, 'active', '2026-01-05'))!)).toEqual({ to: '/plan', search: {} });
    expect(cardLink(knownCard(plan({}, 'archived'))!)).toBeUndefined();
    expect(cardLink(knownCard(plan({ undoneAt: '2026-12-14T10:00:00Z' }))!)).toBeUndefined();
    const sessions: CoachCard = {
      id: meal.id,
      kind: 'sessions',
      action: 'updated',
      sessions: {
        planId: meal.id,
        planName: '10K',
        sessions: [session({ date: '2026-12-10', change: 'removed' }), session()],
      },
    };
    expect(cardLink(knownCard(sessions)!)).toEqual({ to: '/plan', search: { week: '2026-12-14' } });
    const activity: CoachCard = {
      id: meal.id,
      kind: 'activity',
      action: 'deleted',
      activity: {
        activityId: meal.id,
        title: 'Run',
        date: '2026-12-13',
        sport: 'run',
        durationS: 2700,
        distanceM: 8000,
        speedMps: 2.96,
        rpe: null,
      },
    };
    expect(cardLink(knownCard(activity)!)).toBeUndefined();
    expect(cardLink(knownCard({ ...activity, undoneAt: '2026-12-14T10:00:00Z' })!)).toEqual({
      to: '/endurance/$activityId',
      params: { activityId: meal.id },
    });
  });

  it('names a session, its target and what became of it', () => {
    expect(sessionName(session())).toBe('Run');
    expect(sessionName(session({ title: 'Long run' }))).toBe('Long run');
    expect(targetLine(session())).toBe('45 min · 8 km · Z2');
    expect(targetLine(session({ durationS: null, distanceM: null, zone: null }))).toBe('');
    expect(sessionState(session())).toBeNull();
    expect(sessionState(session({ movedFrom: '2026-12-19', status: 'moved' }))).toBe('Moved from Sat, Dec 19');
    expect(sessionState(session({ status: 'skipped' }))).toBe('Skipped');
    // Moved and done at once: what it is now.
    expect(sessionState(session({ movedFrom: '2026-12-19', status: 'done' }))).toBe('Done');
    expect(sessionState(session({ change: 'removed' }))).toBe('Removed');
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
