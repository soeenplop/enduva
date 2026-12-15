/**
 * Energy targets for the nutrition goal (roadmap 3.4): BMR → TDEE → goal pace → daily kcal target → macros. The
 * activity energy in the TDEE is either estimated from an activity level or measured by Apple Health (#496). All energy is in kcal, mass in kg, macros in g.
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

export type BmrFormula = 'mifflin_st_jeor' | 'katch_mcardle';

/** The BMR formula used for a body: Katch–McArdle when a plausible body fat is known, otherwise Mifflin–St Jeor. */
export function bmrFormula(body: BodyInput): BmrFormula {
  const bf = body.bodyFatFraction;
  return bf != null && bf >= PLAUSIBLE_BODY_FAT[0] && bf <= PLAUSIBLE_BODY_FAT[1] ? 'katch_mcardle' : 'mifflin_st_jeor';
}

/** BMR in kcal/day with the formula `bmrFormula` picks. */
export function basalMetabolicRate(body: BodyInput): number {
  return bmrFormula(body) === 'katch_mcardle'
    ? katchMcArdleBmr(body.weightKg, body.bodyFatFraction!)
    : mifflinStJeorBmr(body);
}

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';

/**
 * Classic TDEE multipliers that already include planned exercise (McArdle et al.; the FAO/WHO/UNU 2004 PAL bands
 * cover the same 1.2–1.9 range). Used when the activity energy is estimated.
 */
export const ACTIVITY_FACTORS: Readonly<Record<ActivityLevel, number>> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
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

/**
 * Where the activity energy in the TDEE comes from (#496): `estimate` from the activity level (exercise included),
 * `measure` from the active energy Apple Health recorded (steps, everyday movement and workouts).
 */
export type ActivitySource = 'estimate' | 'measure';

/** Share of the measured active energy credited when the goal doesn't set one: device kcal tend to run high. */
export const DEFAULT_ACTIVE_ENERGY_SHARE = 0.7;

/** The measured active energy is averaged over today and the previous n − 1 days; n is 1 to 7, 7 by default. */
export const ACTIVE_ENERGY_WINDOW_DAYS = { min: 1, max: 7, default: 7 } as const;

/** TDEE factor when the activity energy is measured but no day of the window has data (a sedentary day). */
export const MEASURE_FALLBACK_FACTOR = ACTIVITY_FACTORS.sedentary;

export interface NutritionGoal {
  readonly goal: GoalType;
  /** Magnitude in kg/week; ignored for `maintain`. */
  readonly paceKgPerWeek: number;
  readonly activitySource: ActivitySource;
  /** Used only for `estimate`. */
  readonly activityLevel: ActivityLevel;
  /** Share of the measured active energy credited, 0–1; used only for `measure`. */
  readonly activeEnergyShare?: number;
  /** Days in the averaging window, 1–7; used only for `measure`. */
  readonly activeEnergyWindowDays?: number;
  readonly macroSplit?: MacroSplit;
}

export interface MeasuredActiveEnergy {
  /** Days in the window, today included. */
  readonly windowDays: number;
  /** Days of the window with data; the others count as 0 kcal. */
  readonly daysWithData: number;
  /** Average active kcal per day over the window; null when no day has data. */
  readonly averageKcal: number | null;
  /** The share added to the resting basis, or zero when no day has data. */
  readonly creditedKcal: number;
}

/**
 * The measured active energy of the averaging window. `dailyKcal` lists the window's days, today first; null (or a
 * missing entry) is a day without data, which counts as 0 kcal but still counts in the average. Entries past the
 * window are ignored, and negative or non-finite values count as days without data.
 */
export function measuredActiveEnergy(
  dailyKcal: readonly (number | null)[],
  windowDays: number,
  share: number,
): MeasuredActiveEnergy {
  const { min, max } = ACTIVE_ENERGY_WINDOW_DAYS;
  const n = Math.min(Math.max(Math.round(windowDays), min), max);
  const days = dailyKcal
    .slice(0, n)
    .filter((kcal): kcal is number => kcal !== null && Number.isFinite(kcal) && kcal >= 0);
  if (days.length === 0) return { windowDays: n, daysWithData: 0, averageKcal: null, creditedKcal: 0 };
  const averageKcal = days.reduce((sum, kcal) => sum + kcal, 0) / n;
  return {
    windowDays: n,
    daysWithData: days.length,
    averageKcal,
    creditedKcal: averageKcal * Math.min(Math.max(share, 0), 1),
  };
}

export interface DailyTarget extends MacroTargets {
  readonly bmrFormula: BmrFormula;
  readonly bmrKcal: number;
  /** What the activity energy is added to: BMR for `estimate`, resting energy (BMR fallback) for `measure`. */
  readonly basisKcal: number;
  /** The TDEE factor on the basis; null when measured active energy is added instead. */
  readonly activityFactor: number | null;
  /** Estimated BMR × activity factor, or the resting basis plus credited active energy. */
  readonly tdeeKcal: number;
  /** For `measure` only. */
  readonly activeEnergy?: MeasuredActiveEnergy;
  /** The goal's daily delta (`goalKcalDelta`): negative to lose, positive to gain. */
  readonly goalKcal: number;
  /** The lowest allowed target (`kcalFloor`). */
  readonly floorKcal: number;
  /** TDEE + goal delta, raised to the floor; the target before the medication adjustment. */
  readonly unadjustedKcal: number;
  /** What the medication adjustment changed in the target after the floor; 0 without one. */
  readonly medicationKcal: number;
  /** TDEE + goal delta + medication adjustment, never below the floor. */
  readonly totalKcal: number;
}

/**
 * A medication period's effect on the kcal target (#488), chosen by the user: Enduva gives no medical recommendation.
 * `fixed` adds `kcalPerDay` (negative lowers the target), `percent` adds that share of the computed day target.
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
 * Daily target. With `estimate` the TDEE is BMR × the activity level's factor. With `measure` it is resting energy (BMR fallback) plus the
 * credited share of the average active energy over the window (`activeEnergyKcal`: today first, see
 * `measuredActiveEnergy`), or that basis × 1.2 when no day of the window has data. Then the goal delta, the floor and the
 * medication effect active on the day apply; the floor holds after the medication adjustment as well.
 */
export function dailyTarget(
  body: BodyInput,
  goal: NutritionGoal,
  activeEnergyKcal: readonly (number | null)[] = [],
  medication: MedicationEffect = { kind: 'none' },
  restingKcal?: number,
): DailyTarget {
  const formula = bmrFormula(body);
  const bmrKcal = basalMetabolicRate(body);
  let basisKcal = bmrKcal;
  let activityFactor: number | null;
  let tdeeKcal: number;
  let activeEnergy: MeasuredActiveEnergy | undefined;
  if (goal.activitySource === 'measure') {
    // Resting energy replaces the measured baseline only. Keep the existing BMR safety floor.
    basisKcal = restingKcal ?? bmrKcal;
    activeEnergy = measuredActiveEnergy(
      activeEnergyKcal,
      goal.activeEnergyWindowDays ?? ACTIVE_ENERGY_WINDOW_DAYS.default,
      goal.activeEnergyShare ?? DEFAULT_ACTIVE_ENERGY_SHARE,
    );
    activityFactor = activeEnergy.averageKcal === null ? MEASURE_FALLBACK_FACTOR : null;
    tdeeKcal =
      activityFactor === null
        ? basisKcal + activeEnergy.creditedKcal
        : totalDailyEnergyExpenditure(basisKcal, activityFactor);
  } else {
    activityFactor = ACTIVITY_FACTORS[goal.activityLevel];
    tdeeKcal = totalDailyEnergyExpenditure(bmrKcal, activityFactor);
  }
  const goalKcal = goalKcalDelta(goal.goal, goal.paceKgPerWeek);
  const floorKcal = kcalFloor(bmrKcal, body.sex);
  const unadjustedKcal = Math.max(tdeeKcal + goalKcal, floorKcal);
  const totalKcal = Math.max(unadjustedKcal + medicationAdjustmentKcal(unadjustedKcal, medication), floorKcal);

  return {
    bmrFormula: formula,
    bmrKcal,
    basisKcal,
    activityFactor,
    tdeeKcal,
    ...(activeEnergy === undefined ? {} : { activeEnergy }),
    goalKcal,
    floorKcal,
    unadjustedKcal,
    medicationKcal: totalKcal - unadjustedKcal,
    totalKcal,
    ...macroTargets(totalKcal, body.weightKg, goal.macroSplit),
  };
}
