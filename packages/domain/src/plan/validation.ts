// Plan validation (task 4.2, ADR-0009 → Generation): the sanity rules a generated training plan must pass before it is
// saved. Pure: the API converts the model's answer into sessions and refuses (or retries) a plan with violations.
// Weeks are the 7-day blocks counted from the plan's start; a trailing partial block counts for the range and the
// per-day rules only. Load is the planned training time (session durations), the one measure every session has.

import { daysBetween } from './matching.js';

/** Most a full week's load may exceed the highest earlier week's load by, as a share of it… */
export const PLAN_MAX_WEEKLY_INCREASE = 0.1;
/** …plus this many seconds, so that small early weeks can still grow. */
export const PLAN_WEEKLY_INCREASE_ALLOWANCE_S = 30 * 60;
/** Longest one planned training session. */
export const PLAN_MAX_SESSION_S = 5 * 60 * 60;
/** Most training sessions on one day (a hybrid day may pair a run with strength work). */
export const PLAN_MAX_SESSIONS_PER_DAY = 2;
/** Fewest rest days (days without a training session) in every full week. */
export const PLAN_MIN_REST_DAYS_PER_WEEK = 1;
/** How far a week's load may exceed the weekly time budget, as a share of it. */
export const PLAN_BUDGET_TOLERANCE = 0.1;

/** A planned session as validation sees it. */
export interface ValidatableSession {
  /** `YYYY-MM-DD`. */
  readonly date: string;
  readonly kind: 'endurance' | 'strength' | 'rest';
  readonly durationS: number | null;
}

export interface ValidatablePlan {
  /** `YYYY-MM-DD`. */
  readonly startDate: string;
  /** `YYYY-MM-DD`, inclusive. */
  readonly endDate: string;
  readonly sessions: readonly ValidatableSession[];
  /** Most training days in a week, if the user chose that many. */
  readonly maxTrainingDaysPerWeek?: number | undefined;
  /** The user's weekly time budget in seconds, if they gave one. */
  readonly weeklyBudgetS?: number | undefined;
}

export type PlanViolation =
  /** No training session at all. */
  | { readonly code: 'no_training' }
  /** A session lies outside the plan's range. */
  | { readonly code: 'outside_range'; readonly date: string }
  /** A training session has no positive planned duration. */
  | { readonly code: 'missing_duration'; readonly date: string }
  /** A training session is longer than `PLAN_MAX_SESSION_S`. */
  | { readonly code: 'session_too_long'; readonly date: string }
  /** More than `PLAN_MAX_SESSIONS_PER_DAY` training sessions on a day, or a rest session next to training. */
  | { readonly code: 'day_overloaded'; readonly date: string }
  /** A full week without enough rest days. */
  | { readonly code: 'no_rest_day'; readonly week: number }
  /** A full week with more training days than the user chose. */
  | { readonly code: 'too_many_training_days'; readonly week: number }
  /** A full week's load exceeds the user's weekly budget. */
  | { readonly code: 'over_budget'; readonly week: number }
  /** A full week's load jumps above the highest earlier week by more than the allowed increase. */
  | { readonly code: 'load_jump'; readonly week: number };

const isTraining = (s: ValidatableSession) => s.kind !== 'rest';

/** Every rule the plan breaks; empty when it is valid. Weeks are numbered from 1. */
export function planViolations(plan: ValidatablePlan): PlanViolation[] {
  const violations: PlanViolation[] = [];
  const days = daysBetween(plan.startDate, plan.endDate) + 1;
  const fullWeeks = Math.floor(days / 7);
  const byDay = new Map<number, ValidatableSession[]>();

  for (const session of plan.sessions) {
    const offset = daysBetween(plan.startDate, session.date);
    if (offset < 0 || offset >= days) {
      violations.push({ code: 'outside_range', date: session.date });
      continue;
    }
    byDay.set(offset, [...(byDay.get(offset) ?? []), session]);
    if (!isTraining(session)) continue;
    if (session.durationS === null || !(session.durationS > 0))
      violations.push({ code: 'missing_duration', date: session.date });
    else if (session.durationS > PLAN_MAX_SESSION_S) violations.push({ code: 'session_too_long', date: session.date });
  }
  if (!plan.sessions.some(isTraining)) violations.push({ code: 'no_training' });

  for (const [, sessions] of [...byDay].sort(([a], [b]) => a - b)) {
    const training = sessions.filter(isTraining).length;
    if (training > PLAN_MAX_SESSIONS_PER_DAY || (training > 0 && training < sessions.length))
      violations.push({ code: 'day_overloaded', date: sessions[0]!.date });
  }

  let highestLoad: number | undefined;
  for (let week = 0; week < fullWeeks; week++) {
    let trainingDays = 0;
    let load = 0;
    for (let offset = week * 7; offset < week * 7 + 7; offset++) {
      const training = (byDay.get(offset) ?? []).filter(isTraining);
      if (training.length > 0) trainingDays++;
      for (const session of training) load += session.durationS ?? 0;
    }
    const n = week + 1;
    if (7 - trainingDays < PLAN_MIN_REST_DAYS_PER_WEEK) violations.push({ code: 'no_rest_day', week: n });
    if (plan.maxTrainingDaysPerWeek !== undefined && trainingDays > plan.maxTrainingDaysPerWeek)
      violations.push({ code: 'too_many_training_days', week: n });
    if (plan.weeklyBudgetS !== undefined && load > plan.weeklyBudgetS * (1 + PLAN_BUDGET_TOLERANCE))
      violations.push({ code: 'over_budget', week: n });
    if (
      highestLoad !== undefined &&
      load > highestLoad * (1 + PLAN_MAX_WEEKLY_INCREASE) + PLAN_WEEKLY_INCREASE_ALLOWANCE_S
    )
      violations.push({ code: 'load_jump', week: n });
    highestLoad = Math.max(highestLoad ?? 0, load);
  }
  return violations;
}
