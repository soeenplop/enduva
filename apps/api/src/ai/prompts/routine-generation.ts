// AI routine generation (task 2.11): a weekly program from a goal in a few fixed choices. Input is data-minimised
// (docs/privacy/ai-data-flows.md): the user's choices, the volume limits and the global exercise library's keys; no
// free text, no workout history and nothing about the account. The output is loosely typed on purpose: ranges and
// exercise keys are checked and repaired deterministically on the server (`fitProgramToLimits`), so only a malformed
// answer costs a retry.
import type { VolumeLimits } from '@enduva/domain';
import * as z from 'zod';

import { definePrompt } from './prompt.js';

/** A library exercise the model may pick, by its stable key, grouped by its first primary muscle. */
export interface CatalogEntry {
  readonly slug: string;
  readonly muscle: string;
}

export interface RoutineGenerationInput {
  readonly goal: string;
  readonly daysPerWeek: number;
  readonly experience: string;
  readonly limits: VolumeLimits & { readonly repsMin: number; readonly repsMax: number };
  /** Sorted by muscle, then slug, so the same choices always render the same request. */
  readonly catalog: readonly CatalogEntry[];
}

const SYSTEM = {
  en: `You are a strength coach. Design a weekly strength training program from the athlete's choices: exactly one
session per training day, each a balanced selection for the goal and experience level. Use only exercise keys from
the given list, each at most once per session. Respect the limits: exercises and sets per session, sets per exercise,
weekly working sets per primary muscle, reps between the bounds. Give a rep range (reps to repsMax) or a fixed rep
target (repsMax null), and rest in seconds. Name the program and each session briefly in English. No medical advice.`,
  de: `Du bist Krafttrainer. Erstelle aus den Angaben der Person einen wöchentlichen Krafttrainingsplan: genau eine
Einheit pro Trainingstag, jeweils eine ausgewogene Auswahl für Ziel und Erfahrungsstufe. Verwende nur Übungsschlüssel
aus der Liste, jeden höchstens einmal pro Einheit. Halte die Grenzen ein: Übungen und Sätze pro Einheit, Sätze pro
Übung, wöchentliche Arbeitssätze pro Hauptmuskel, Wiederholungen innerhalb der Grenzen. Gib einen Wiederholungsbereich
(reps bis repsMax) oder ein festes Ziel (repsMax null) und die Pause in Sekunden an. Benenne den Plan und jede Einheit
kurz auf Deutsch. Keine medizinischen Ratschläge.`,
} as const;

const GeneratedExercise = z.object({
  exercise: z.string(),
  sets: z.int(),
  reps: z.int(),
  repsMax: z.int().nullable(),
  restS: z.int(),
});

export const GeneratedProgramOutput = z.object({
  name: z.string(),
  sessions: z.array(z.object({ name: z.string(), exercises: z.array(GeneratedExercise) })).min(1),
});
export type GeneratedProgramOutput = z.output<typeof GeneratedProgramOutput>;

/** `muscle: slug, slug` lines. */
function catalogLines(catalog: readonly CatalogEntry[]): string {
  const byMuscle = new Map<string, string[]>();
  for (const { slug, muscle } of catalog) byMuscle.set(muscle, [...(byMuscle.get(muscle) ?? []), slug]);
  return [...byMuscle].map(([muscle, slugs]) => `${muscle}: ${slugs.join(', ')}`).join('\n');
}

export const routineGenerationPrompt = definePrompt({
  id: 'routine-generation',
  version: 1,
  feature: 'routine_generation',
  output: GeneratedProgramOutput,
  render: ({ catalog, ...choices }: RoutineGenerationInput, locale) => ({
    system: SYSTEM[locale],
    prompt: `Choices and limits:\n${JSON.stringify(choices)}\n\nExercise keys by primary muscle:\n${catalogLines(catalog)}`,
  }),
});
