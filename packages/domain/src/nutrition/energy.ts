/**
 * Energy targets for the nutrition goal (roadmap 3.4): BMR → TDEE → goal pace → daily kcal target → macros, plus the
 * dynamic target that adds training energy. All energy is in kcal, mass in kg, macros in g.
 *
 * Not medical advice: these are population estimates with roughly ±10 % error for an individual.
 */

/** Biological sex as stored on the profile; `null` when the user hasn't set it. */
export type Sex = 'female' | 'male';

export interface BodyInput {
  readonly sex: Sex | null;
  readonly weightKg: number;
  readonly heightCm: number;
  readonly ageYears: number;
  /** Body fat as a fraction (0.18 = 18 %). Switches BMR to Katch–McArdle when known. */
  readonly bodyFatFraction?: number | null;
}

/**
 * Sex constant of Mifflin–St Jeor (Mifflin et al. 1990, Am J Clin Nutr 51:241–247):
 * `BMR = 10·kg + 6.25·cm − 5·years + s`, with s = +5 (male) / −161 (female).
 * Without a known sex we use the midpoint, −78.
 */
const MIFFLIN_SEX_CONSTANT: Readonly<Record<Sex | 'unknown', number>> = { male: 5, female: -161, unknown: -78 };

/** Mifflin–St Jeor BMR in kcal/day. */
export function mifflinStJeorBmr(body: Omit<BodyInput, 'bodyFatFraction'>): number {
  const s = MIFFLIN_SEX_CONSTANT[body.sex ?? 'unknown'];
  return 10 * body.weightKg + 6.25 * body.heightCm - 5 * body.ageYears + s;
}

/** Katch–McArdle BMR in kcal/day: `370 + 21.6 · lean body mass (kg)` (McArdle, Katch & Katch, Exercise Physiology). */
export function katchMcArdleBmr(weightKg: number, bodyFatFraction: number): number {
  return 370 + 21.6 * weightKg * (1 - bodyFatFraction);
}

/** Body fat fractions outside this range are treated as unknown (likely a percent/fraction mix-up or bad data). */
const PLAUSIBLE_BODY_FAT: readonly [number, number] = [0.03, 0.6];

/** BMR in kcal/day: Katch–McArdle when a plausible body fat is known, otherwise Mifflin–St Jeor. */
export function basalMetabolicRate(body: BodyInput): number {
  const bf = body.bodyFatFraction;
  if (bf != null && bf >= PLAUSIBLE_BODY_FAT[0] && bf <= PLAUSIBLE_BODY_FAT[1]) {
    return katchMcArdleBmr(body.weightKg, bf);
  }
  return mifflinStJeorBmr(body);
}

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';

/**
 * Classic TDEE multipliers that already include planned exercise (McArdle et al.; the FAO/WHO/UNU 2004 PAL bands
 * cover the same 1.2–1.9 range). Used when the dynamic target is off.
 */
export const ACTIVITY_FACTORS: Readonly<Record<ActivityLevel, number>> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

/**
 * Multipliers for daily life **without** exercise (job, steps, chores; NEAT). Used when training energy is added
 * separately, so exercise isn't counted twice. Enduva's own values: sedentary keeps the classic 1.2 (desk day), the
 * other levels rise in smaller steps because the classic ones mostly add exercise sessions per week.
 */
export const NON_EXERCISE_ACTIVITY_FACTORS: Readonly<Record<ActivityLevel, number>> = {
  sedentary: 1.2,
  light: 1.3,
  moderate: 1.4,
  active: 1.5,
  very_active: 1.6,
};

/** Total daily energy expenditure in kcal/day: `BMR × activity factor`. */
export function totalDailyEnergyExpenditure(bmrKcal: number, activityFactor: number): number {
  return bmrKcal * activityFactor;
}

export type GoalType = 'lose' | 'maintain' | 'gain';

/** Energy content of 1 kg body mass change (Wishnofsky 1958, ≈ 3500 kcal/lb). */
export const KCAL_PER_KG_BODY_MASS = 7700;

/** Pace is clamped to this many kg/week; faster changes are not supported as a goal. */
export const MAX_PACE_KG_PER_WEEK = 1;

/** Absolute minimum daily intake without medical supervision (common clinical guidance: 1200 ♀ / 1500 ♂). */
export const MIN_DAILY_KCAL: Readonly<Record<Sex | 'unknown', number>> = { female: 1200, male: 1500, unknown: 1200 };

/** Daily kcal delta for a goal: negative to lose, positive to gain. `paceKgPerWeek` is a magnitude. */
export function goalKcalDelta(goal: GoalType, paceKgPerWeek: number): number {
  if (goal === 'maintain') return 0;
  const pace = Math.min(Math.max(paceKgPerWeek, 0), MAX_PACE_KG_PER_WEEK);
  const delta = (pace * KCAL_PER_KG_BODY_MASS) / 7;
  return goal === 'lose' ? -delta : delta;
}

/** Lowest allowed daily target: never below BMR, never below the absolute minimum. */
export function kcalFloor(bmrKcal: number, sex: Sex | null): number {
  return Math.max(bmrKcal, MIN_DAILY_KCAL[sex ?? 'unknown']);
}

export interface MacroSplit {
  /** Protein in g per kg body weight (ISSN position stand 2017: 1.4–2.0 for athletes). */
  readonly proteinGPerKg: number;
  /** Share of total kcal from fat, 0–1 (DGE: 0.30; 0.20–0.35 is the usual range). */
  readonly fatShare: number;
}

export const DEFAULT_MACRO_SPLIT: MacroSplit = { proteinGPerKg: 1.8, fatShare: 0.3 };

/** Atwater factors in kcal per gram. */
export const KCAL_PER_GRAM = { protein: 4, fat: 9, carbs: 4 } as const;

export interface MacroTargets {
  readonly proteinG: number;
  readonly fatG: number;
  readonly carbsG: number;
  /** True when the protein target alone exceeded the kcal target and was cut to fit it. */
  readonly proteinCapped: boolean;
}

/**
 * Macro grams for a kcal target: protein from body weight, fat as a share of kcal, carbs take the rest. When protein
 * and fat leave nothing for carbs, carbs are 0 and fat is reduced to fit. The macros never add up to more than `kcal`:
 * a protein target above it is cut to `kcal` (fat and carbs 0) and flagged with `proteinCapped`.
 */
export function macroTargets(kcal: number, weightKg: number, split: MacroSplit = DEFAULT_MACRO_SPLIT): MacroTargets {
  const budget = Math.max(kcal, 0);
  const wantedProteinG = split.proteinGPerKg * weightKg;
  const proteinG = Math.min(wantedProteinG, budget / KCAL_PER_GRAM.protein);
  const left = budget - proteinG * KCAL_PER_GRAM.protein;
  const fatKcal = Math.min(budget * split.fatShare, left);
  return {
    proteinG,
    fatG: fatKcal / KCAL_PER_GRAM.fat,
    carbsG: (left - fatKcal) / KCAL_PER_GRAM.carbs,
    proteinCapped: proteinG < wantedProteinG,
  };
}

/** How training energy enters the daily target: not at all, scaled by a factor, or fully. */
export type DynamicMode = 'off' | 'partial' | 'full';

/** Share of training energy eaten back in `partial` mode when the goal doesn't set one (device kcal tend to overshoot). */
export const DEFAULT_PARTIAL_TRAINING_FACTOR = 0.5;

export interface NutritionGoal {
  readonly goal: GoalType;
  /** Magnitude in kg/week; ignored for `maintain`. */
  readonly paceKgPerWeek: number;
  readonly activityLevel: ActivityLevel;
  readonly dynamicMode: DynamicMode;
  /** Share of training energy added in `partial` mode, 0–1. */
  readonly trainingEnergyFactor?: number;
  readonly macroSplit?: MacroSplit;
}

export interface DailyTarget extends MacroTargets {
  readonly bmrKcal: number;
  /** Target before training energy: TDEE + goal delta + medication adjustment, floored. */
  readonly baseKcal: number;
  /** What the medication adjustment changed in `baseKcal` after the floor; 0 without one. */
  readonly medicationKcal: number;
  readonly trainingKcalAdded: number;
  readonly totalKcal: number;
}

/**
 * A medication period's effect on the kcal target (#488), chosen by the user: Enduva gives no medical recommendation.
 * `fixed` adds `kcalPerDay` (negative lowers the target), `percent` adds that share of the computed day target
 * (base plus the training energy added).
 */
export type MedicationEffect =
  | { readonly kind: 'none' }
  | { readonly kind: 'fixed'; readonly kcalPerDay: number }
  | { readonly kind: 'percent'; readonly percent: number };

/** The kcal a medication effect adds to a day target (before the floor). */
export function medicationAdjustmentKcal(dayKcal: number, effect: MedicationEffect): number {
  if (effect.kind === 'fixed') return effect.kcalPerDay;
  if (effect.kind === 'percent') return (dayKcal * effect.percent) / 100;
  return 0;
}

export interface MedicationPeriodSpan {
  /** `YYYY-MM-DD`, inclusive. */
  readonly startDate: string;
  /** `YYYY-MM-DD`, inclusive; null while ongoing. */
  readonly endDate: string | null;
}

/**
 * The period active on a `YYYY-MM-DD` day. When periods overlap (a dose change recorded without ending the old one),
 * the one that started last wins, so a new period takes effect from its start day. On the same start day the
 * earlier one in `periods` wins: pass them most recently changed first.
 */
export function activeMedicationPeriod<T extends MedicationPeriodSpan>(
  periods: readonly T[],
  day: string,
): T | undefined {
  let active: T | undefined;
  for (const period of periods) {
    if (period.startDate > day || (period.endDate !== null && period.endDate < day)) continue;
    if (active === undefined || period.startDate > active.startDate) active = period;
  }
  return active;
}

/**
 * Daily target. `trainingKcal` lists the active energy (excluding basal) of the day's activities and strength
 * workouts; sessions without a value are left out. With the dynamic target on, the base uses
 * `NON_EXERCISE_ACTIVITY_FACTORS` so exercise is only counted through `trainingKcal`. `medication` is the effect of
 * the medication period active on the day: a percentage applies to the whole day target, training included. The
 * adjustment is carried in the base, and the floor still applies to it.
 */
export function dailyTarget(
  body: BodyInput,
  goal: NutritionGoal,
  trainingKcal: readonly number[] = [],
  medication: MedicationEffect = { kind: 'none' },
): DailyTarget {
  const bmrKcal = basalMetabolicRate(body);
  const dynamic = goal.dynamicMode !== 'off';
  const factor = (dynamic ? NON_EXERCISE_ACTIVITY_FACTORS : ACTIVITY_FACTORS)[goal.activityLevel];
  const tdee = totalDailyEnergyExpenditure(bmrKcal, factor);
  const floor = kcalFloor(bmrKcal, body.sex);
  const unadjustedKcal = Math.max(tdee + goalKcalDelta(goal.goal, goal.paceKgPerWeek), floor);

  const share =
    goal.dynamicMode === 'full'
      ? 1
      : goal.dynamicMode === 'partial'
        ? Math.min(Math.max(goal.trainingEnergyFactor ?? DEFAULT_PARTIAL_TRAINING_FACTOR, 0), 1)
        : 0;
  const training = trainingKcal.reduce((sum, kcal) => sum + (Number.isFinite(kcal) && kcal > 0 ? kcal : 0), 0);
  const trainingKcalAdded = training * share;
  // The adjustment applies to the day target (floored base + training) and the floor holds for the base afterwards.
  const adjustment = medicationAdjustmentKcal(unadjustedKcal + trainingKcalAdded, medication);
  const baseKcal = Math.max(unadjustedKcal + adjustment, floor);
  const totalKcal = baseKcal + trainingKcalAdded;

  return {
    bmrKcal,
    baseKcal,
    medicationKcal: baseKcal - unadjustedKcal,
    trainingKcalAdded,
    totalKcal,
    ...macroTargets(totalKcal, body.weightKg, goal.macroSplit),
  };
}
