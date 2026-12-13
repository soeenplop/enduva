// Plan fixtures for plan validation (task 4.2): one valid plan per focus, built from weekly templates the way a coach
// would write them, starting on Monday 2027-01-04.
import type { ValidatablePlan, ValidatableSession } from '../../src/index.js';

export const START = '2027-01-04';

/** A day of a weekly template: weekday 0 (the plan's first weekday) to 6, kind and minutes. */
export type TemplateDay = readonly [weekday: number, kind: ValidatableSession['kind'], minutes: number | null];

export function dayOf(offset: number): string {
  return new Date(Date.parse(`${START}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

/** A plan of `weeks.length` weeks, each the template days with minutes scaled by the week's factor. */
export function planOf(
  template: readonly TemplateDay[],
  factors: readonly number[],
  extra: Partial<ValidatablePlan> = {},
): ValidatablePlan {
  const sessions = factors.flatMap((factor, week) =>
    template.map(([weekday, kind, minutes]) => ({
      date: dayOf(week * 7 + weekday),
      kind,
      durationS: minutes === null ? null : kind === 'rest' ? null : Math.round(minutes * 60 * factor),
    })),
  );
  return { startDate: START, endDate: dayOf(factors.length * 7 - 1), sessions, ...extra };
}

/** Three easy runs and a long run; Wednesday, Friday and Sunday off. */
export const ENDURANCE_WEEK: readonly TemplateDay[] = [
  [0, 'endurance', 45],
  [1, 'endurance', 40],
  [3, 'endurance', 50],
  [5, 'endurance', 90],
];
/** Build, build, build, recovery week, build. */
export const ENDURANCE_FACTORS = [1, 1.08, 1.16, 0.8, 1.24];

/** Three full-body sessions. */
export const STRENGTH_WEEK: readonly TemplateDay[] = [
  [0, 'strength', 60],
  [2, 'strength', 60],
  [4, 'strength', 60],
  [6, 'rest', null],
];
export const STRENGTH_FACTORS = [1, 1, 1.05, 1.1];

/** Run and strength on Monday, two more runs, one strength day. */
export const HYBRID_WEEK: readonly TemplateDay[] = [
  [0, 'endurance', 30],
  [0, 'strength', 45],
  [2, 'endurance', 45],
  [3, 'strength', 50],
  [5, 'endurance', 75],
];
export const HYBRID_FACTORS = [1, 1.05, 1.1, 0.85, 1.15, 1.2];
