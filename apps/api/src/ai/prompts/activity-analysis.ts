// The post-activity analysis (task 1.9, #518, #520): a coach's read of one session against the user's history and
// current state, with 2–3 concrete recommendations, in the user's language. Input is data-minimised
// (docs/privacy/ai-data-flows.md): aggregates only, no title, notes, route, time of day, food names or account data. Its blocks come from the shared
// context builders (src/ai/context) and fit a hard size cap (`fitToBudget`).
import { LOAD_GUIDANCE } from './load-guidance.js';
import * as z from 'zod';

import type { BodyContext } from '../context/body.js';
import { fitToBudget } from '../context/budget.js';
import type { ComparableSession, HistoryWeek, PersonalRecord } from '../context/history.js';
import type { MedicationPeriodContext } from '../context/medication.js';
import type { NutritionContext } from '../context/nutrition.js';
import type { SessionContext } from '../context/session.js';
import type { StrengthSession } from '../context/strength.js';
import type { TrainingLoadContext } from '../context/training-load.js';
import { definePrompt } from './prompt.js';

export interface AnalysisContext {
  readonly session: SessionContext;
  readonly comparableSessions?: readonly ComparableSession[] | undefined;
  readonly trainingLoad?: TrainingLoadContext | undefined;
  readonly strength?: readonly StrengthSession[] | undefined;
  readonly weeklyHistory?: readonly HistoryWeek[] | undefined;
  readonly nutrition?: NutritionContext | undefined;
  readonly medication?: readonly MedicationPeriodContext[] | undefined;
  readonly body?: BodyContext | undefined;
  readonly personalRecords?: readonly PersonalRecord[] | undefined;
}

/** The prompt's input: the context within the size cap. */
export type AnalysisInput = AnalysisContext;

/** What goes first when the context is too large: what the analysis can best do without. `session` always stays. */
export const ANALYSIS_DROP_ORDER = [
  'personalRecords',
  'body',
  'medication',
  'nutrition',
  'weeklyHistory',
  'strength',
  'trainingLoad',
  'comparableSessions',
] as const satisfies readonly (keyof AnalysisContext)[];

/** The input from its blocks: a fixed key order (the same data renders the same request), within the size cap. */
export function analysisInput(context: AnalysisContext, maxChars?: number): AnalysisInput {
  const ordered: AnalysisContext = {
    session: context.session,
    ...(context.comparableSessions === undefined ? {} : { comparableSessions: context.comparableSessions }),
    ...(context.trainingLoad === undefined ? {} : { trainingLoad: context.trainingLoad }),
    ...(context.strength === undefined ? {} : { strength: context.strength }),
    ...(context.weeklyHistory === undefined ? {} : { weeklyHistory: context.weeklyHistory }),
    ...(context.nutrition === undefined ? {} : { nutrition: context.nutrition }),
    ...(context.medication === undefined ? {} : { medication: context.medication }),
    ...(context.body === undefined ? {} : { body: context.body }),
    ...(context.personalRecords === undefined ? {} : { personalRecords: context.personalRecords }),
  };
  return fitToBudget(ordered, ANALYSIS_DROP_ORDER, maxChars).context;
}

const SYSTEM = {
  en: `You are an endurance coach. Analyse one training session for the athlete, in English, using the data below.
The athlete already sees the session's totals (duration, distance, pace, heart rate, elevation, energy) on the
activity card: don't repeat them. Use them only to compare.
Write plain text without headings or lists, at most 6 sentences:
- First, 1–2 sentences on how this session compares with the athlete's history and current state: pace or speed at a
  similar heart rate compared with similar sessions, heart-rate zones, drift between the halves, pacing across laps, splits
  or swim sets, training load and form, recent strength work, nutrition and body weight, where the data allows it.
- Then 2–3 concrete recommendations for the next sessions, each tied to a number in the data.
Device laps, kilometre splits and swim sets are separate views of the same session: never add them up or compare
their sums with the total. Only point out a mismatch or an inconsistency if the data clearly shows it. Compare
nutrition only with the targets given in it, and not for days with few meals logged: the diary may be incomplete. If a block is
missing, don't mention it and don't guess its content. Medication is context only, e.g. for a lower energy intake:
never comment on the medication, its dose or its effect setting and never suggest changing them. No medical advice
or diagnoses. State a pace as given, e.g. 6:16 min/km (swims 1:55 min/100 m), and a ride's speed in km/h; never use m/s.`,
  de: `Du bist Ausdauertrainer. Analysiere eine Trainingseinheit für die Sportlerin oder den Sportler, auf Deutsch,
anhand der Daten unten. Die Gesamtwerte der Einheit (Dauer, Distanz, Pace, Herzfrequenz, Höhenmeter, Energie) stehen
schon auf der Aktivitätskarte: wiederhole sie nicht. Nutze sie nur zum Vergleich.
Schreibe Fließtext ohne Überschriften oder Listen, höchstens 6 Sätze:
- Zuerst 1–2 Sätze dazu, wie sich die Einheit zur bisherigen Historie und zum aktuellen Zustand verhält: Pace oder
  Tempo bei ähnlicher Herzfrequenz im Vergleich zu ähnlichen Einheiten, Herzfrequenzzonen, Drift zwischen den Hälften,
  Pacing über Runden, Kilometer-Splits oder Schwimmserien, Trainingsbelastung und Form, Krafttraining der letzten Tage,
  Ernährung und Körpergewicht, soweit die Daten es zulassen.
- Dann 2–3 konkrete Empfehlungen für die nächsten Einheiten, jede mit Bezug auf einen Wert aus den Daten.
Geräterunden, Kilometer-Splits und Schwimmserien sind getrennte Sichten auf dieselbe Einheit: zähle sie nie zusammen
und vergleiche ihre Summen nicht mit dem Gesamtwert. Weise nur auf Abweichungen oder Unstimmigkeiten hin, wenn die
Daten sie eindeutig zeigen. Vergleiche Ernährung nur mit den Zielen, die in den Daten stehen, und nicht für Tage mit
wenigen erfassten Mahlzeiten: das Tagebuch kann unvollständig sein. Fehlt ein Block, erwähne ihn nicht und rate seinen
Inhalt nicht. Medikamente sind nur Kontext, etwa für eine geringere Energiezufuhr: bewerte und kommentiere weder das
Medikament noch seine Dosis oder die eingestellte Wirkung und schlage nie vor, sie zu ändern. Keine medizinischen
Ratschläge oder Diagnosen. Gib eine Pace wie in den Daten an, z. B. 6:16 min/km (Schwimmen 1:55 min/100 m), und das
Tempo einer Radfahrt in km/h; verwende nie m/s.`,
} as const;

/** The legend lines of the medication and body blocks, shared with the strength analysis. */
export const MEDICATION_LEGEND = `- medication: medication periods, context only; startedDaysAgo and endedDaysAgo (null while ongoing) count days
  before this session's day; kcalEffect (none, fixed kcal per day, percent) with kcalEffectValue is the change to the
  daily energy target the athlete configured for it.`;
export const BODY_LEGEND = `- body: mean weight per week (weightWeeks, weeksAgo 0 = the 7 days before), the latest weight and body fat with
  daysAgo; goal is the weight goal with its pace in kg per week.`;

/** What the blocks and units mean; the same for both languages, like the data. */
const LEGEND = `Data (JSON). Units: seconds, metres, bpm, kg, kcal, grams; load on the scale trainingLoad.scale names (TRIMP^exp: Banister, about 1.75 times TSS; TSS: one hour at threshold is 100; TRIMP^exp when absent). pace is m:ss min/km
  (swims min/100 m); rides and other sports have speedKmh instead.
- session: this session. deviceLaps, kmSplits and swimSets are separate views of it (never add them up);
  heartRateZones.percent is the time share of zones 1-5; drift compares the first and second
  half, decouplingPercent > 5 means heart rate rose relative to speed; bestEfforts are its best times by distance.
- comparableSessions: the latest earlier sessions of the same sport within 20 % of its distance.
- trainingLoad: ctl (fitness), atl (fatigue), tsb (form) by daysBefore this session; vo2max now and 8 weeks earlier;
  thresholds (hrMax, hrRest, lthr, thresholdPace, css as a pace per 100 m).
- strength: strength workouts of the 14 days before, hoursBefore this session, muscles by working sets.
- weeklyHistory: same-sport volume per week, weeksAgo 0 = the 7 days before; metresPerBeat is efficiency.
- nutrition: logged daily totals, possibly incomplete (mealsLogged, entries); daysBefore 0 = the session's day,
  including food after the session; targets are null when none is set.
${MEDICATION_LEGEND}
${BODY_LEGEND}
- personalRecords: the best earlier times by distance in this sport.`;

export const activityAnalysisPrompt = definePrompt({
  id: 'activity-analysis',
  version: 7,
  feature: 'activity_analysis',
  output: z.object({ analysis: z.string().min(1).max(2000) }),
  render: (input: AnalysisInput, locale) => ({
    system: SYSTEM[locale] + '\n' + LOAD_GUIDANCE[locale],
    prompt: `${LEGEND}\n${JSON.stringify(input)}`,
  }),
});
