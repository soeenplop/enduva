import type { PlanGenerationRequest } from '@enduva/contracts';
import { addDays, mondayOf } from './week';

// The "Create plan" page's pure parts (#652): its first choices and the generated plan by week for the preview.

type Session = { readonly date: string };

export interface DraftDay<S extends Session> {
  readonly date: string;
  readonly sessions: S[];
}

export interface DraftWeek<S extends Session> {
  /** 1 for the plan's first week. */
  readonly number: number;
  readonly days: DraftDay<S>[];
}

/** The plan's days from `startDate` to `endDate` in weeks of seven, each day with its sessions in the given order. */
export function draftWeeks<S extends Session>(plan: {
  readonly startDate: string;
  readonly endDate: string;
  readonly sessions: readonly S[];
}): DraftWeek<S>[] {
  const weeks: DraftWeek<S>[] = [];
  for (let day = plan.startDate, i = 0; day <= plan.endDate; day = addDays(day, 1), i++) {
    if (i % 7 === 0) weeks.push({ number: weeks.length + 1, days: [] });
    weeks.at(-1)!.days.push({ date: day, sessions: plan.sessions.filter((s) => s.date === day) });
  }
  return weeks;
}

/** The Monday on or after `today`: plans start on a fresh week by default. */
export const nextMonday = (today: string): string => {
  const monday = mondayOf(today);
  return monday === today ? today : addDays(monday, 7);
};

/** The form's first choices: an 8-week endurance plan of runs, 3 days and 4 hours a week. */
export const defaultChoices = (today: string): PlanGenerationRequest => ({
  focus: 'endurance',
  goal: null,
  sports: ['run'],
  experience: 'beginner',
  startDate: nextMonday(today),
  weeks: 8,
  daysPerWeek: 3,
  hoursPerWeek: 4,
});

/** `choices` with the focus changed, keeping the sports valid: none for strength, at least one otherwise. */
export function withFocus(
  choices: PlanGenerationRequest,
  focus: PlanGenerationRequest['focus'],
): PlanGenerationRequest {
  if (focus === 'strength') return { ...choices, focus, sports: [] };
  return { ...choices, focus, sports: choices.sports.length === 0 ? ['run'] : choices.sports };
}
