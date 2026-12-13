// The choices and answers the plan generation recordings (test/fixtures/ai/plan-generation-*.json) were made with: a
// four-week hybrid plan for a half marathon, starting on Monday 2027-01-04.
import type { PlanGenerationRequest } from '@enduva/contracts';

import type { GeneratedPlanOutput } from '../src/ai/prompts/plan-generation.js';

export const CHOICES: PlanGenerationRequest = {
  focus: 'hybrid',
  goal: 'First half marathon in April',
  sports: ['run'],
  experience: 'intermediate',
  startDate: '2027-01-04',
  weeks: 4,
  daysPerWeek: 4,
  hoursPerWeek: 5,
};

const WORDS = {
  en: {
    name: 'Half Marathon Base',
    easy: 'Easy run',
    strength: 'Full-body strength',
    intervals: 'Intervals',
    long: 'Long run',
    note: 'Keep it conversational.',
  },
  de: {
    name: 'Halbmarathon-Grundlage',
    easy: 'Lockerer Lauf',
    strength: 'Ganzkörperkraft',
    intervals: 'Intervalle',
    long: 'Langer Lauf',
    note: 'Im Plauderton laufen.',
  },
} as const;

/** One week's sessions, the minutes scaled by `factor`: 260 minutes on four days at factor 1. */
function week(locale: 'en' | 'de', factor: number, extraDays = 0): GeneratedPlanOutput['weeks'][number] {
  const w = WORDS[locale];
  const min = (minutes: number) => Math.round(minutes * factor);
  const run = (day: number, title: string, minutes: number, distanceKm: number | null, zone: number | null) => ({
    day,
    kind: 'endurance' as const,
    sport: 'run',
    title,
    notes: zone === 2 ? w.note : null,
    durationMin: min(minutes),
    distanceKm,
    zone,
  });
  const strength = (day: number, minutes: number) => ({
    day,
    kind: 'strength' as const,
    sport: null,
    title: w.strength,
    notes: null,
    durationMin: min(minutes),
    distanceKm: null,
    zone: null,
  });
  return {
    sessions: [
      run(1, w.easy, 40, 7, 2),
      strength(1, 45),
      run(3, w.intervals, 45, null, 4),
      strength(4, 50),
      run(6, w.long, 80, 13, 2),
      // Extra easy runs on the rest days, to break the rest-day rule.
      ...[2, 5, 7].slice(0, extraDays).map((day) => run(day, w.easy, 20, null, 1)),
    ],
  };
}

/** A plan of the choices' four weeks with the weekly factors. */
export function answer(
  locale: 'en' | 'de',
  factors: readonly number[] = [1, 1.08, 1.16, 0.8],
  extraDays: readonly number[] = [],
): GeneratedPlanOutput {
  return { name: WORDS[locale].name, weeks: factors.map((factor, i) => week(locale, factor, extraDays[i] ?? 0)) };
}
