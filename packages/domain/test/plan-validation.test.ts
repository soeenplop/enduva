import { describe, expect, it } from 'vitest';

import { PLAN_MAX_SESSION_S, planViolations, type ValidatablePlan } from '../src/index.js';
import {
  dayOf,
  ENDURANCE_FACTORS,
  ENDURANCE_WEEK,
  HYBRID_FACTORS,
  HYBRID_WEEK,
  planOf,
  START,
  STRENGTH_FACTORS,
  STRENGTH_WEEK,
} from './fixtures/plans.js';

const endurance = planOf(ENDURANCE_WEEK, ENDURANCE_FACTORS);
const withSessions = (plan: ValidatablePlan, sessions: ValidatablePlan['sessions']): ValidatablePlan => ({
  ...plan,
  sessions,
});

describe('planViolations', () => {
  it.each([
    ['endurance', endurance],
    ['strength', planOf(STRENGTH_WEEK, STRENGTH_FACTORS, { maxTrainingDaysPerWeek: 3, weeklyBudgetS: 3 * 3600 })],
    ['hybrid', planOf(HYBRID_WEEK, HYBRID_FACTORS, { maxTrainingDaysPerWeek: 4, weeklyBudgetS: 5 * 3600 })],
  ])('accepts a valid %s plan', (_focus, plan) => {
    expect(planViolations(plan)).toEqual([]);
  });

  it('accepts a return to the earlier peak after a recovery week, and a trailing partial week', () => {
    const plan = planOf(ENDURANCE_WEEK, [1, 1.1, 0.6, 1.1]);
    expect(planViolations({ ...plan, endDate: dayOf(30) })).toEqual([]);
  });

  it('refuses a plan without training', () => {
    expect(planViolations(withSessions(endurance, []))).toEqual([{ code: 'no_training' }]);
    expect(planViolations(withSessions(endurance, [{ date: START, kind: 'rest', durationS: null }]))).toEqual([
      { code: 'no_training' },
    ]);
  });

  it('refuses sessions outside the range', () => {
    const before = { date: '2027-01-03', kind: 'endurance', durationS: 1800 } as const;
    const after = { date: dayOf(35), kind: 'endurance', durationS: 1800 } as const;
    expect(planViolations(withSessions(endurance, [...endurance.sessions, before, after]))).toEqual([
      { code: 'outside_range', date: '2027-01-03' },
      { code: 'outside_range', date: dayOf(35) },
    ]);
  });

  it('refuses training sessions without a duration or longer than the cap', () => {
    const [first, second, ...rest] = endurance.sessions;
    const plan = withSessions(endurance, [
      { ...first!, durationS: null },
      { ...second!, durationS: PLAN_MAX_SESSION_S + 1 },
      ...rest,
    ]);
    expect(planViolations(plan)).toEqual([
      { code: 'missing_duration', date: first!.date },
      { code: 'session_too_long', date: second!.date },
    ]);
  });

  it('refuses more than two training sessions a day, and rest next to training', () => {
    const run = { date: START, kind: 'endurance', durationS: 1200 } as const;
    expect(planViolations(withSessions(endurance, [...endurance.sessions, run, run]))).toContainEqual({
      code: 'day_overloaded',
      date: START,
    });
    expect(
      planViolations(withSessions(endurance, [...endurance.sessions, { date: START, kind: 'rest', durationS: null }])),
    ).toEqual([{ code: 'day_overloaded', date: START }]);
  });

  it('refuses a full week without a rest day', () => {
    const daily = planOf(
      Array.from({ length: 7 }, (_, weekday) => [weekday, 'endurance', 30] as const),
      [1, 1],
    );
    expect(planViolations(daily)).toEqual([
      { code: 'no_rest_day', week: 1 },
      { code: 'no_rest_day', week: 2 },
    ]);
  });

  it('refuses more training days than chosen and more load than the budget', () => {
    expect(planViolations({ ...endurance, maxTrainingDaysPerWeek: 3 })).toEqual(
      ENDURANCE_FACTORS.map((_, week) => ({ code: 'too_many_training_days', week: week + 1 })),
    );
    // 225 minutes in the first week; the budget allows 3.5 h plus 10 %.
    const violations = planViolations({ ...endurance, weeklyBudgetS: 3.5 * 3600 });
    expect(violations).toEqual([
      { code: 'over_budget', week: 2 },
      { code: 'over_budget', week: 3 },
      { code: 'over_budget', week: 5 },
    ]);
  });

  it('refuses a week-over-week load jump', () => {
    // 225 → 360 minutes: more than 10 % plus 30 minutes.
    expect(planViolations(planOf(ENDURANCE_WEEK, [1, 1.6]))).toEqual([{ code: 'load_jump', week: 2 }]);
    // A jump right after a recovery week counts against the earlier peak, not the recovery week.
    expect(planViolations(planOf(ENDURANCE_WEEK, [1, 0.5, 1.6]))).toEqual([{ code: 'load_jump', week: 3 }]);
  });

  it('lets a small first week grow by the absolute allowance', () => {
    // 30 → 60 minutes: within 30 min * 1.1 + 30 min.
    expect(planViolations(planOf([[0, 'endurance', 30]], [1, 2]))).toEqual([]);
    expect(planViolations(planOf([[0, 'endurance', 30]], [1, 2.2]))).toEqual([{ code: 'load_jump', week: 2 }]);
  });
});
