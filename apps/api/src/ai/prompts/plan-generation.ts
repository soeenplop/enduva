// AI plan generation (task 4.2): a training plan of whole weeks from a goal in a few choices. Input is data-minimised
// (docs/privacy/ai-data-flows.md): the user's choices, their goal in their own words, the weekday the plan starts on
// and the validation rules; no history, no dates and nothing about the account. The output is loosely typed on
// purpose: the server converts it into sessions and validates them (`planViolations`); an answer that fails either is
// retried once.
import * as z from 'zod';

import { definePrompt } from './prompt.js';

export interface PlanGenerationInput {
  readonly focus: string;
  readonly goal: string | null;
  readonly sports: readonly string[];
  readonly experience: string;
  readonly weeks: number;
  readonly daysPerWeek: number;
  readonly hoursPerWeek: number;
  /** The weekday of day 1, in English (`Monday`). */
  readonly firstDay: string;
  readonly rules: {
    readonly maxSessionMinutes: number;
    readonly maxSessionsPerDay: number;
    readonly minRestDaysPerWeek: number;
    readonly maxWeeklyIncreasePercent: number;
    readonly weeklyIncreaseAllowanceMinutes: number;
  };
}

const SYSTEM = {
  en: `You are an endurance and strength coach. Design a training plan from the athlete's choices: exactly the given
number of weeks, each with its sessions on days 1 to 7 of that week (day 1 is the given weekday). Plan endurance
sessions only in the given sports and strength sessions only for the strength or hybrid focus. Leave rest days without
sessions. Respect the rules: at most daysPerWeek training days and at least the minimum rest days per week, at most
the sessions per day, every session at most the maximum minutes, each week's total minutes within hoursPerWeek, and no
week's total more than the allowed percentage plus the allowance minutes above the highest earlier week. Build up
gradually, add a lighter recovery week every three to four weeks and taper before a race goal. Give every session a
duration in minutes; endurance sessions may add a distance in kilometres and a heart-rate zone 1 to 5. Name the plan
and each session briefly in English; notes are one or two short sentences or null. No medical advice.`,
  de: `Du bist Ausdauer- und Krafttrainer. Erstelle aus den Angaben der Person einen Trainingsplan: genau die angegebene
Zahl Wochen, jede mit ihren Einheiten an den Tagen 1 bis 7 der Woche (Tag 1 ist der angegebene Wochentag). Plane
Ausdauereinheiten nur in den angegebenen Sportarten und Krafteinheiten nur bei Fokus Kraft oder Hybrid. Lass Ruhetage
ohne Einheiten. Halte die Regeln ein: höchstens daysPerWeek Trainingstage und mindestens die Ruhetage pro Woche,
höchstens die Einheiten pro Tag, jede Einheit höchstens die maximalen Minuten, die Wochensumme innerhalb von
hoursPerWeek und keine Wochensumme mehr als den erlaubten Prozentsatz plus die Zusatzminuten über der höchsten
früheren Woche. Steigere allmählich, plane alle drei bis vier Wochen eine leichtere Erholungswoche und vor einem
Wettkampfziel ein Tapering. Gib jeder Einheit eine Dauer in Minuten; Ausdauereinheiten können eine Distanz in
Kilometern und eine Herzfrequenzzone 1 bis 5 haben. Benenne den Plan und jede Einheit kurz auf Deutsch; Notizen sind
ein oder zwei kurze Sätze oder null. Keine medizinischen Ratschläge.`,
} as const;

const GeneratedSession = z.object({
  day: z.int(),
  kind: z.enum(['endurance', 'strength']),
  sport: z.string().nullable(),
  title: z.string(),
  notes: z.string().nullable(),
  durationMin: z.number(),
  distanceKm: z.number().nullable(),
  zone: z.int().nullable(),
});

export const GeneratedPlanOutput = z.object({
  name: z.string(),
  weeks: z.array(z.object({ sessions: z.array(GeneratedSession) })).min(1),
});
export type GeneratedPlanOutput = z.output<typeof GeneratedPlanOutput>;

export const planGenerationPrompt = definePrompt({
  id: 'plan-generation',
  version: 1,
  feature: 'plan_generation',
  output: GeneratedPlanOutput,
  render: ({ goal, ...choices }: PlanGenerationInput, locale) => ({
    system: SYSTEM[locale],
    // The goal is the user's own text: last, and marked as data.
    prompt: `Choices and rules:\n${JSON.stringify(choices)}\n\nGoal (the athlete's words): ${JSON.stringify(goal)}`,
  }),
});
