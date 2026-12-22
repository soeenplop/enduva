// The strength workout analysis (#520): a coach's read of one strength workout against the user's earlier workouts and
// current state, with 2–3 concrete recommendations, in the user's language. Input is data-minimised
// (docs/privacy/ai-data-flows.md): aggregates and library exercise names only, no title, notes, custom exercise names,
// times of day, food names or account data. Its blocks come from the shared context builders (src/ai/context) and fit
// a hard size cap (`fitToBudget`).
import { LOAD_GUIDANCE } from './load-guidance.js';
import * as z from 'zod';

import type { BodyContext } from '../context/body.js';
import { fitToBudget } from '../context/budget.js';
import type { MedicationPeriodContext } from '../context/medication.js';
import type { NutritionContext } from '../context/nutrition.js';
import type { RecentEnduranceSession } from '../context/recent-endurance.js';
import type { StrengthSession } from '../context/strength.js';
import type { StrengthOverview } from '../context/strength-overview.js';
import type { TrainingLoadContext } from '../context/training-load.js';
import type { ExerciseProgression, WorkoutSessionContext } from '../context/workout.js';
import { BODY_LEGEND, MEDICATION_LEGEND } from './activity-analysis.js';
import { definePrompt } from './prompt.js';

export interface WorkoutAnalysisInput {
  readonly workout: WorkoutSessionContext;
  readonly progression?: readonly ExerciseProgression[] | undefined;
  readonly strengthOverview?: StrengthOverview | undefined;
  readonly recentEndurance?: readonly RecentEnduranceSession[] | undefined;
  readonly trainingLoad?: TrainingLoadContext | undefined;
  readonly strength?: readonly StrengthSession[] | undefined;
  readonly nutrition?: NutritionContext | undefined;
  readonly medication?: readonly MedicationPeriodContext[] | undefined;
  readonly body?: BodyContext | undefined;
}

/** What goes first when the context is too large: what the analysis can best do without. `workout` always stays. */
export const WORKOUT_ANALYSIS_DROP_ORDER = [
  'body',
  'medication',
  'nutrition',
  'strength',
  'trainingLoad',
  'recentEndurance',
  'strengthOverview',
  'progression',
] as const satisfies readonly (keyof WorkoutAnalysisInput)[];

/** The input from its blocks: a fixed key order (the same data renders the same request), within the size cap. */
export function workoutAnalysisInput(context: WorkoutAnalysisInput, maxChars?: number): WorkoutAnalysisInput {
  const ordered: WorkoutAnalysisInput = { workout: context.workout };
  for (const key of [
    'progression',
    'strengthOverview',
    'recentEndurance',
    'trainingLoad',
    'strength',
    'nutrition',
    'medication',
    'body',
  ] as const)
    if (context[key] !== undefined) Object.assign(ordered, { [key]: context[key] });
  return fitToBudget(ordered, WORKOUT_ANALYSIS_DROP_ORDER, maxChars).context;
}

const SYSTEM = {
  en: `You are a strength coach. Analyse one strength workout for the athlete, in English, using the data below.
The athlete already sees the workout's exercises, sets and totals: don't list them again. Use them only to compare.
Write plain text without headings or lists, at most 6 sentences:
- First, 1–2 sentences on how this workout went and compares: progression against the earlier workouts with the same
  exercises (top weight, estimated 1RM, volume), records, effort (RPE, reps in reserve), gaps between sets within an exercise, volume per
  muscle group and imbalances over the last weeks, and fatigue from recent endurance sessions, training load,
  nutrition and body weight, where the data allows it.
- Then 2–3 concrete recommendations for the next workouts, each tied to a number in the data.
Only point out a mismatch or an inconsistency if the data clearly shows it. Compare nutrition only with the targets
given in it, and not for days with few meals logged: the diary may be incomplete. If a block is missing, don't mention
it and don't guess its content. Medication is context only, e.g. for a lower energy intake: never comment on the
medication, its dose or its effect setting and never suggest changing them. No medical advice or diagnoses.`,
  de: `Du bist Krafttrainer. Analysiere ein Krafttraining für die Sportlerin oder den Sportler, auf Deutsch, anhand
der Daten unten. Übungen, Sätze und Gesamtwerte des Trainings sieht sie oder er schon: zähle sie nicht erneut auf.
Nutze sie nur zum Vergleich.
Schreibe Fließtext ohne Überschriften oder Listen, höchstens 6 Sätze:
- Zuerst 1–2 Sätze dazu, wie das Training lief und sich einordnet: Progression gegenüber den früheren Trainings mit
  denselben Übungen (Höchstgewicht, geschätztes 1RM, Volumen), Rekorde, Anstrengung (RPE, Wiederholungen in Reserve),
  Abstände zwischen Sätzen derselben Übung, Volumen pro Muskelgruppe und Ungleichgewichte der letzten Wochen sowie Ermüdung durch
  Ausdauereinheiten der letzten Tage, Trainingsbelastung, Ernährung und Körpergewicht, soweit die Daten es zulassen.
- Dann 2–3 konkrete Empfehlungen für die nächsten Trainings, jede mit Bezug auf einen Wert aus den Daten.
Weise nur auf Abweichungen oder Unstimmigkeiten hin, wenn die Daten sie eindeutig zeigen. Vergleiche Ernährung nur mit
den Zielen, die in den Daten stehen, und nicht für Tage mit wenigen erfassten Mahlzeiten: das Tagebuch kann
unvollständig sein. Fehlt ein Block, erwähne ihn nicht und rate seinen Inhalt nicht. Medikamente sind nur Kontext,
etwa für eine geringere Energiezufuhr: bewerte nie das Medikament, seine Dosis oder die eingestellte Wirkung und
schlage nie vor, sie zu ändern. Keine medizinischen Ratschläge oder Diagnosen.`,
} as const;

/** What the blocks and units mean; the same for both languages, like the data. */
const LEGEND = `Data (JSON). Units: seconds, minutes (…Min), kg, km, bpm, kcal, grams; load on the scale trainingLoad.scale names (TRIMP^exp: Banister, about 1.75 times TSS; TSS: one hour at threshold is 100; TRIMP^exp when absent).
- workout: this strength workout. muscles: working sets and volume (kg × reps) per primary muscle group. exercises in
  order: warm-ups excluded from sets, volume and records; bestE1rmKg is the estimated one-rep max; medianRestS is the
  median gap between completed sets within the same exercise (rest plus the set); newRecords are records beaten against all earlier workouts
  (max_weight, est_1rm, max_volume_set, max_reps); firstTime means no earlier workout had the exercise; name is null
  for a custom exercise. If exercisesOmitted is present, exercise details, working-set and volume totals, muscle
  totals and the rest metric cover only the listed exercises.
- progression: the latest earlier workouts with each exercise (exercise is its index in workout.exercises), daysAgo.
- strengthOverview: working sets and volume per primary muscle group in the 4 weeks before this workout (recent) and
  the 4 weeks before those (previous), and the best estimated 1RM of the most trained library exercises in each.
- recentEndurance: endurance sessions of the 7 days before, hoursBefore this workout.
- trainingLoad: ctl (fitness), atl (fatigue), tsb (form) by daysBefore this workout; vo2max now and 8 weeks earlier;
  thresholds.
- strength: the other strength workouts of the 14 days before, hoursBefore this workout, muscles by working sets.
- nutrition: logged daily totals, possibly incomplete (mealsLogged, entries); daysBefore 0 = the workout's day,
  including food after the workout; targets are null when none is set.
${MEDICATION_LEGEND.replaceAll('session', 'workout')}
${BODY_LEGEND}`;

export const workoutAnalysisPrompt = definePrompt({
  id: 'workout-analysis',
  version: 4,
  feature: 'workout_analysis',
  output: z.object({ analysis: z.string().min(1).max(2000) }),
  render: (input: WorkoutAnalysisInput, locale) => ({
    system: SYSTEM[locale] + '\n' + LOAD_GUIDANCE[locale],
    prompt: `${LEGEND}\n${JSON.stringify(input)}`,
  }),
});
