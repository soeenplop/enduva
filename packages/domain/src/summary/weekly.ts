// Weekly summary (task 4.7): training (planned vs. done sessions, volume, load, RPE) and nutrition (intake vs. targets)
// of one calendar week. Pure: the API loads the week's records and targets, this aggregates them and picks the
// highlights the apps phrase in the user's language. No AI: every number and highlight follows from the records.

import { ADAPT_HIGH_RPE, ADAPT_MIN_RPE_RATINGS } from '../plan/adaptation.js';

/** Intake within this share of the target counts as on target (energy, per day and on average). */
export const SUMMARY_KCAL_TOLERANCE = 0.1;
/** Average protein below this share of its target counts as low. */
export const SUMMARY_PROTEIN_LOW_SHARE = 0.9;
/** Fewer logged days than this make the nutrition numbers a partial picture: no verdict against the target. */
export const SUMMARY_MIN_LOGGED_DAYS = 4;
/** Below this share of the planned sessions done, the plan week counts as mostly missed. */
export const SUMMARY_MISSED_SHARE = 0.5;

/** Slack for floating-point rounding, so an intake of exactly ±10 % counts as within the tolerance. */
const RATIO_EPSILON = 1e-9;
/** How far `intake` is from `target`, as a share of it (positive above, negative below). */
const deviation = (intake: number, target: number) => intake / target - 1;

export const summaryHighlights = [
  'plan_complete',
  'plan_missed',
  'no_training',
  'high_rpe',
  'kcal_on_target',
  'kcal_above_target',
  'kcal_below_target',
  'protein_low',
  'few_days_logged',
  'no_nutrition',
] as const;
export type SummaryHighlight = (typeof summaryHighlights)[number];

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` plus `days`. */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** The first day of the week holding `date`, for weeks starting on ISO weekday `weekStartDay` (1 Monday … 7 Sunday). */
export function weekStartOf(date: string, weekStartDay: number): string {
  const isoDay = ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
  return addDays(date, -((isoDay - weekStartDay + 7) % 7));
}

/** A planned training session of the week (rest days are left out). */
export interface SummarySession {
  readonly kind: 'endurance' | 'strength';
  readonly status: 'planned' | 'done' | 'skipped' | 'moved';
}

export type SummaryActivity = {
  readonly sport: string;
  readonly durationS: number;
  readonly distanceM: number | null;
  /** TSS-equivalent load; null when no method applies. */
  readonly load: number | null;
  readonly rpe: number | null;
};

export type SummaryWorkout = {
  /** Null for a workout without an end. */
  readonly durationS: number | null;
  /** Completed working sets (no warm-ups). */
  readonly workingSets: number;
  /** Weight × reps of those sets, in kg. */
  readonly volumeKg: number;
  readonly load: number | null;
  readonly rpe: number | null;
};

export interface Macros {
  readonly kcal: number;
  readonly proteinG: number;
  readonly carbsG: number;
  readonly fatG: number;
}

/** A day with at least one diary entry: its totals and its targets (null without a goal and complete profile). */
export interface SummaryNutritionDay {
  readonly date: string;
  readonly intake: Macros;
  readonly target: Macros | null;
}

/** The training-load series around the week, if the user has one. */
export interface SummaryLoadSeries {
  /** Fitness at the end of the week, and the day before it started (null without a value then). */
  readonly ctlEnd: number;
  readonly ctlStart: number | null;
  /** Form at the end of the week. */
  readonly tsbEnd: number;
}

export interface WeeklySummaryInput {
  readonly sessions: readonly SummarySession[];
  readonly activities: readonly SummaryActivity[];
  readonly workouts: readonly SummaryWorkout[];
  readonly nutrition: readonly SummaryNutritionDay[];
  readonly load?: SummaryLoadSeries | undefined;
}

export interface SportVolume {
  readonly sport: string;
  readonly sessions: number;
  readonly durationS: number;
  readonly distanceM: number;
}

export interface WeeklyTraining {
  /** The week's planned training sessions of the user's plans; null without any. */
  readonly plan: {
    readonly planned: number;
    readonly done: number;
    readonly skipped: number;
    /** Neither done nor skipped (still planned or moved). */
    readonly open: number;
    readonly completionPercent: number;
  } | null;
  /** Endurance activities and strength workouts together. */
  readonly sessions: number;
  readonly durationS: number;
  readonly distanceM: number;
  /** Sum of the scored sessions' load; null when none is scored. */
  readonly load: number | null;
  /** Sessions without a load (no method applies, e.g. missing thresholds). */
  readonly unscoredSessions: number;
  /** Mean session RPE; null without a rating. */
  readonly averageRpe: number | null;
  readonly rpeRatings: number;
  /** Endurance volume per sport, most time first. */
  readonly sports: SportVolume[];
  readonly strength: {
    readonly workouts: number;
    readonly durationS: number;
    readonly workingSets: number;
    readonly volumeKg: number;
  };
  readonly fitness: { readonly ctl: number; readonly ctlChange: number | null; readonly tsb: number } | null;
}

export interface WeeklyNutrition {
  readonly daysLogged: number;
  /** Mean intake per logged day; null without one. */
  readonly averageIntake: Macros | null;
  /** Mean target over the logged days that have one; null without. */
  readonly averageTarget: Macros | null;
  /** Logged days with a target, and those whose energy is within the tolerance of it. */
  readonly daysWithTarget: number;
  readonly daysOnTarget: number;
}

export interface WeeklySummary {
  readonly training: WeeklyTraining;
  readonly nutrition: WeeklyNutrition;
  /** What stands out, most important first. */
  readonly highlights: SummaryHighlight[];
}

const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const round = (value: number, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

function averageMacros(items: readonly Macros[]): Macros | null {
  if (items.length === 0) return null;
  const mean = (key: keyof Macros) => round(sum(items.map((m) => m[key])) / items.length);
  return { kcal: mean('kcal'), proteinG: mean('proteinG'), carbsG: mean('carbsG'), fatG: mean('fatG') };
}

function training(input: WeeklySummaryInput): WeeklyTraining {
  const { sessions, activities, workouts } = input;
  const done = sessions.filter((s) => s.status === 'done').length;
  const skipped = sessions.filter((s) => s.status === 'skipped').length;
  const loads = [...activities, ...workouts].map((s) => s.load);
  const scored = loads.filter((l): l is number => l !== null);
  const rpe = [...activities, ...workouts].map((s) => s.rpe).filter((r): r is number => r !== null);
  const bySport = new Map<string, SportVolume>();
  for (const a of activities) {
    const prev = bySport.get(a.sport) ?? { sport: a.sport, sessions: 0, durationS: 0, distanceM: 0 };
    bySport.set(a.sport, {
      sport: a.sport,
      sessions: prev.sessions + 1,
      durationS: prev.durationS + a.durationS,
      distanceM: prev.distanceM + (a.distanceM ?? 0),
    });
  }
  const strengthS = sum(workouts.map((w) => w.durationS ?? 0));
  const { load } = input;
  return {
    plan:
      sessions.length === 0
        ? null
        : {
            planned: sessions.length,
            done,
            skipped,
            open: sessions.length - done - skipped,
            completionPercent: Math.round((done / sessions.length) * 100),
          },
    sessions: activities.length + workouts.length,
    durationS: round(sum(activities.map((a) => a.durationS)) + strengthS),
    distanceM: round(sum(activities.map((a) => a.distanceM ?? 0))),
    load: scored.length === 0 ? null : round(sum(scored)),
    unscoredSessions: loads.length - scored.length,
    averageRpe: rpe.length === 0 ? null : round(sum(rpe) / rpe.length, 1),
    rpeRatings: rpe.length,
    sports: [...bySport.values()]
      .map((s) => ({ ...s, durationS: round(s.durationS), distanceM: round(s.distanceM) }))
      .sort((a, b) => b.durationS - a.durationS || a.sport.localeCompare(b.sport)),
    strength: {
      workouts: workouts.length,
      durationS: round(strengthS),
      workingSets: sum(workouts.map((w) => w.workingSets)),
      volumeKg: round(sum(workouts.map((w) => w.volumeKg))),
    },
    fitness:
      load === undefined
        ? null
        : {
            ctl: round(load.ctlEnd, 1),
            ctlChange: load.ctlStart === null ? null : round(load.ctlEnd - load.ctlStart, 1),
            tsb: round(load.tsbEnd, 1),
          },
  };
}

function nutrition(days: readonly SummaryNutritionDay[]): WeeklyNutrition {
  const withTarget = days.filter((d): d is SummaryNutritionDay & { target: Macros } => d.target !== null);
  return {
    daysLogged: days.length,
    averageIntake: averageMacros(days.map((d) => d.intake)),
    averageTarget: averageMacros(withTarget.map((d) => d.target)),
    daysWithTarget: withTarget.length,
    daysOnTarget: withTarget.filter(
      (d) =>
        d.target.kcal > 0 &&
        Math.abs(deviation(d.intake.kcal, d.target.kcal)) <= SUMMARY_KCAL_TOLERANCE + RATIO_EPSILON,
    ).length,
  };
}

function highlights(t: WeeklyTraining, n: WeeklyNutrition, input: WeeklySummaryInput): SummaryHighlight[] {
  const out: SummaryHighlight[] = [];
  if (t.plan !== null && t.plan.done === t.plan.planned) out.push('plan_complete');
  else if (t.plan !== null && t.plan.done / t.plan.planned < SUMMARY_MISSED_SHARE) out.push('plan_missed');
  if (t.sessions === 0) out.push('no_training');
  // The unrounded mean, as the plan adaptation judges it (packages/domain → plan/adaptation).
  const rpe = [...input.activities, ...input.workouts].flatMap((s) => (s.rpe === null ? [] : [s.rpe]));
  if (rpe.length >= ADAPT_MIN_RPE_RATINGS && sum(rpe) / rpe.length >= ADAPT_HIGH_RPE) out.push('high_rpe');
  if (n.daysLogged === 0) {
    out.push('no_nutrition');
    return out;
  }
  if (n.daysLogged < SUMMARY_MIN_LOGGED_DAYS) {
    // Too few days to judge intake against the target either way.
    out.push('few_days_logged');
    return out;
  }
  // Intake vs. target is judged over the logged days with a target only, so the comparison is like for like.
  const judged = input.nutrition.filter((d) => d.target !== null);
  const intake = averageMacros(judged.map((d) => d.intake));
  const target = n.averageTarget;
  if (intake !== null && target !== null && target.kcal > 0) {
    const off = deviation(intake.kcal, target.kcal);
    if (off > SUMMARY_KCAL_TOLERANCE + RATIO_EPSILON) out.push('kcal_above_target');
    else if (off < -SUMMARY_KCAL_TOLERANCE - RATIO_EPSILON) out.push('kcal_below_target');
    else out.push('kcal_on_target');
    if (target.proteinG > 0 && intake.proteinG < target.proteinG * SUMMARY_PROTEIN_LOW_SHARE) out.push('protein_low');
  }
  return out;
}

/** The summary of a week's training and nutrition. */
export function weeklySummary(input: WeeklySummaryInput): WeeklySummary {
  const t = training(input);
  const n = nutrition(input.nutrition);
  return { training: t, nutrition: n, highlights: highlights(t, n, input) };
}
