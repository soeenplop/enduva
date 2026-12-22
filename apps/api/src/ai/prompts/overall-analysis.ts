// The overall analysis (#520): a coach's holistic read of the athlete's current state across endurance, strength,
// training load, nutrition, medication and body, with risks, a focus for the next 1–2 weeks and concrete
// recommendations, in the user's language. Input is data-minimised (docs/privacy/ai-data-flows.md): aggregates only,
// no titles, notes, locations, food names or free text. Its blocks come from the shared context builders
// (src/ai/context) and fit a hard size cap (`fitToBudget`).
import { OVERALL_LOAD_GUIDANCE } from './load-guidance.js';
import * as z from 'zod';

import type { ActiveEnergyWindow } from '../context/active-energy.js';
import type { BodyContext } from '../context/body.js';
import { fitToBudget } from '../context/budget.js';
import type { HistoryWeek, PersonalRecord } from '../context/history.js';
import type { LoadBalance } from '../context/load-balance.js';
import type { MedicationPeriodContext } from '../context/medication.js';
import type { NutritionContext } from '../context/nutrition.js';
import type { SportsOverview } from '../context/sports.js';
import type { StrengthOverview } from '../context/strength-overview.js';
import type { TrainingLoadContext } from '../context/training-load.js';
import { definePrompt } from './prompt.js';

export interface OverallContext {
  readonly trainingLoad?: TrainingLoadContext | undefined;
  readonly loadBalance?: LoadBalance | undefined;
  readonly sports?: SportsOverview | undefined;
  readonly strength?: StrengthOverview | undefined;
  readonly nutrition?: NutritionContext | undefined;
  readonly activeEnergy?: readonly ActiveEnergyWindow[] | undefined;
  readonly medication?: readonly MedicationPeriodContext[] | undefined;
  readonly body?: BodyContext | undefined;
  readonly weeklyVolume?: readonly HistoryWeek[] | undefined;
  /** Best times by sport over its standard distances. */
  readonly personalRecords?: Readonly<Record<string, readonly PersonalRecord[]>> | undefined;
}

/** The blocks in their fixed order: the same data renders the same request. */
export const OVERALL_BLOCKS = [
  'trainingLoad',
  'loadBalance',
  'sports',
  'strength',
  'nutrition',
  'activeEnergy',
  'medication',
  'body',
  'weeklyVolume',
  'personalRecords',
] as const satisfies readonly (keyof OverallContext)[];
export type OverallBlock = (typeof OVERALL_BLOCKS)[number];

/** What goes first when the context is too large: what the analysis can best do without. Every block is optional. */
export const OVERALL_DROP_ORDER = [
  'personalRecords',
  'weeklyVolume',
  'activeEnergy',
  'medication',
  'body',
  'nutrition',
  'strength',
  'sports',
  'loadBalance',
  'trainingLoad',
] as const satisfies readonly OverallBlock[];

/** Cap on the overall context's JSON, in characters: more blocks than a single session's, about 6k tokens. */
export const OVERALL_MAX_CHARS = 24_000;

export interface OverallInput {
  readonly context: OverallContext;
  /** The blocks sent and the ones dropped by the cap, in `OVERALL_BLOCKS` order. */
  readonly blocks: readonly OverallBlock[];
  readonly dropped: readonly OverallBlock[];
}

/** The input from its blocks: a fixed key order, missing blocks left out, within the size cap. */
export function overallInput(context: OverallContext, maxChars = OVERALL_MAX_CHARS): OverallInput {
  const ordered = Object.fromEntries(
    OVERALL_BLOCKS.flatMap((key) => (context[key] === undefined ? [] : [[key, context[key]]])),
  ) as OverallContext;
  const fitted = fitToBudget(ordered, OVERALL_DROP_ORDER, maxChars);
  return {
    context: fitted.context,
    blocks: OVERALL_BLOCKS.filter((key) => fitted.context[key] !== undefined),
    dropped: OVERALL_BLOCKS.filter((key) => fitted.dropped.includes(key)),
  };
}

const SYSTEM = {
  en: `You are an endurance and strength coach. Write an overall analysis of the athlete's current state for them, in
English, using the data below: endurance, strength, training load, nutrition, medication and body, as far as given.
- assessment: 3–6 sentences on the current state and the trends of the last weeks, each point tied to numbers in the data.
- risks: up to 4 short points, e.g. a fast ramp rate, high monotony or strain, negative form for long, unbalanced muscle
  groups, energy intake far below expenditure or a weight trend off the goal's pace. Empty if there are none.
- focus: 1–2 sentences on what to focus on in the next 1–2 weeks.
- training: 2–4 concrete training recommendations, each tied to a number in the data.
- nutrition: up to 3 concrete nutrition recommendations, only if nutrition data is given, else empty.
Use configured nutrition targets when present. Without an energy target, you may flag intake far below measured
expenditure over a comparable period if the diary and measurements have sufficient coverage. Active energy is only
part of total expenditure. Do not infer a full energy balance or invent a target. Skip comparisons for days with few
meals logged: the diary may be incomplete. Medication periods are context only, as the user configured them: never
comment on the medication, its dose or whether to take it, and give no medical advice or diagnoses. If a block is
missing, don't mention it and don't guess its content. If there is little data, say so briefly and keep the
recommendations general. State a pace as e.g. 6:16 min/km (swims 1:55 min/100 m) and a ride's speed in km/h; never
use m/s.`,
  de: `Du bist Ausdauer- und Krafttrainer. Schreibe eine Gesamtanalyse des aktuellen Zustands der Sportlerin oder des
Sportlers, auf Deutsch, anhand der Daten unten: Ausdauer, Kraft, Trainingsbelastung, Ernährung, Medikation und Körper,
soweit vorhanden.
- assessment: 3–6 Sätze zum aktuellen Zustand und zu den Trends der letzten Wochen, jeder Punkt mit Bezug auf Werte aus
  den Daten.
- risks: bis zu 4 kurze Punkte, z. B. schneller Anstieg der Fitness (ramp rate), hohe Monotonie oder Belastung, lange
  negative Form, unausgewogene Muskelgruppen, Energiezufuhr weit unter dem Verbrauch oder ein Gewichtstrend abseits des
  Zieltempos. Leer, wenn es keine gibt.
- focus: 1–2 Sätze dazu, worauf in den nächsten 1–2 Wochen der Fokus liegen sollte.
- training: 2–4 konkrete Trainingsempfehlungen, jede mit Bezug auf einen Wert aus den Daten.
- nutrition: bis zu 3 konkrete Ernährungsempfehlungen, nur wenn Ernährungsdaten vorhanden sind, sonst leer.
Verwende die eingestellten Ernährungsziele, soweit vorhanden. Ohne Energieziel darfst du auf eine Zufuhr weit unter
dem gemessenen Verbrauch in einem vergleichbaren Zeitraum hinweisen, wenn Tagebuch und Messungen ausreichend
vollständig sind. Aktive Energie ist nur ein Teil des Gesamtverbrauchs. Leite daraus keine vollständige Energiebilanz
ab und erfinde kein Ziel. Vergleiche keine Tage mit wenigen erfassten Mahlzeiten: Das Tagebuch kann unvollständig sein.
Medikationsphasen sind nur Kontext, so wie die Person sie eingetragen hat:
kommentiere nie das Medikament, seine Dosis oder ob es genommen werden soll, und gib keine medizinischen Ratschläge
oder Diagnosen. Fehlt ein Block, erwähne ihn nicht und rate seinen Inhalt nicht. Gibt es wenige Daten, sage das kurz
und halte die Empfehlungen allgemein. Gib eine Pace z. B. als 6:16 min/km an (Schwimmen 1:55 min/100 m) und das Tempo
einer Radfahrt in km/h; verwende nie m/s.`,
} as const;

/** What the blocks and units mean; the same for both languages, like the data. The coach's overview sends it too. */
export const OVERALL_LEGEND = `Data (JSON). Units: seconds, metres, bpm, kg, kcal, grams; load on the scale trainingLoad.scale names (TRIMP^exp: Banister, about 1.75 times TSS; TSS: one hour at threshold is 100; TRIMP^exp when absent); pace as m:ss min/km (swims min/100 m). Days and weeks count back from today.
- trainingLoad: ctl (fitness), atl (fatigue), tsb (form) by daysBefore today; vo2max now and 8 weeks earlier;
  thresholds (hrMax, hrRest, lthr, thresholdPace, css as a pace per 100 m).
- loadBalance: rampRate (CTL change over 7 days), monotony and strain of the last 7 days, weekLoad; split of the load
  between endurance sessions and strength workouts over the last 7 and 28 days.
- sports: endurance volume per sport, recent = the last 4 weeks, previous = the 4 weeks before; metresPerBeat is
  efficiency (higher is better); intensity = share (%) of the recent moving time by intensity factor
  (easy < 0.75 <= moderate < 0.9 <= hard; unknown without a load).
- strength: workouts and working sets and volume per muscle group, recent 4 weeks vs the 4 before; best estimated 1RM
  per library exercise in both windows.
- nutrition: logged daily totals of the last 14 days, possibly incomplete (mealsLogged, entries); targets are null when
  none is set.
- activeEnergy: measured daily active energy (Apple Health) averaged over the last 7 and 28 days.
- medication: medication periods as the user entered them (substance from a fixed list, dose, frequency, started and
  ended days ago, the effect on the energy target they configured).
- body: mean weight per week (weeksAgo 0 = the last 7 days), the latest weight, body fat, and the goal (lose, maintain
  or gain, at paceKgPerWeek).
- weeklyVolume: all endurance sports per week for 8 weeks.
- personalRecords: best times by sport over standard distances, with days ago.`;

const recommendations = (max: number) => z.array(z.string().min(1).max(400)).max(max);

export const OverallAnalysisOutput = z.object({
  assessment: z.string().min(1).max(2000),
  risks: recommendations(4),
  focus: z.string().min(1).max(600),
  training: recommendations(4),
  nutrition: recommendations(3),
});
export type OverallAnalysisOutput = z.output<typeof OverallAnalysisOutput>;

export const overallAnalysisPrompt = definePrompt({
  id: 'overall-analysis',
  version: 5,
  feature: 'overall_analysis',
  output: OverallAnalysisOutput,
  render: (input: OverallInput, locale) => ({
    system: SYSTEM[locale] + '\n' + OVERALL_LOAD_GUIDANCE[locale],
    prompt: `${OVERALL_LEGEND}\n${JSON.stringify(input.context)}`,
  }),
});
