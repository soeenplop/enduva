import * as z from 'zod';

// Nutrition goal and daily targets (task 3.5, 03-domain-model → Nutrition). The goal is one row per user, REST only
// (not a synced entity); the targets are computed per request with the domain's `dailyTarget` (task 3.4), from an
// estimated or a measured activity energy (#496). The value
// lists and ranges match the database checks (packages/db/src/schema/nutrition-goal.ts).

export const NutritionGoalType = z.enum(['lose', 'maintain', 'gain']).meta({ id: 'NutritionGoalType' });
export type NutritionGoalType = z.output<typeof NutritionGoalType>;

export const NutritionActivityLevel = z
  .enum(['sedentary', 'light', 'moderate', 'active', 'very_active'])
  .meta({ id: 'NutritionActivityLevel', description: 'Daily life with exercise; used only for `estimate`' });
export type NutritionActivityLevel = z.output<typeof NutritionActivityLevel>;

export const NutritionActivitySource = z.enum(['estimate', 'measure']).meta({
  id: 'NutritionActivitySource',
  description:
    'Where the activity energy comes from: `estimate` from `activityLevel` (exercise included, workouts don’t change the target), `measure` from the all-day active energy Apple Health recorded: resting energy (BMR fallback) plus `activeEnergyShare` of its average over `activeEnergyWindowDays`',
});
export type NutritionActivitySource = z.output<typeof NutritionActivitySource>;

/** The measured active energy's credit share: 0–1 in 0.1 steps. */
const isTenth = (value: number) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9;

/** Body of `PUT /v1/nutrition/goal`: the whole goal. Optional fields left out or null use the defaults. */
export const NutritionGoalData = z
  .strictObject({
    goal: NutritionGoalType,
    paceKgPerWeek: z
      .number()
      .min(0)
      .max(1)
      .meta({ description: 'Weight change per week in kg, a magnitude; ignored for `maintain`' }),
    activitySource: NutritionActivitySource,
    activityLevel: NutritionActivityLevel,
    activeEnergyShare: z
      .number()
      .min(0)
      .max(1)
      .refine(isTenth, 'a multiple of 0.1')
      .default(0.7)
      .meta({ description: 'Share of the measured active energy credited, in 0.1 steps; used only for `measure`' }),
    activeEnergyWindowDays: z.int().min(1).max(7).default(7).meta({
      description:
        'Days the measured active energy is averaged over: today (its running total) and the n − 1 days before; used only for `measure`',
    }),
    proteinGPerKg: z
      .number()
      .min(0.5)
      .max(4)
      .nullable()
      .default(null)
      .meta({ description: 'Custom protein in g per kg body weight; null is 1.8' }),
    fatShare: z
      .number()
      .min(0.1)
      .max(0.6)
      .nullable()
      .default(null)
      .meta({ description: 'Custom share of kcal from fat; null is 0.3' }),
  })
  .meta({ id: 'NutritionGoalData' });
export type NutritionGoalData = z.output<typeof NutritionGoalData>;

export const NutritionGoal = z
  .object({
    ...NutritionGoalData.shape,
    activeEnergyShare: z.number(),
    activeEnergyWindowDays: z.int(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'NutritionGoal' });
export type NutritionGoal = z.output<typeof NutritionGoal>;

export const NutritionTargetsQuery = z.strictObject({
  date: z.iso.date().optional().meta({ description: 'The local day; today in the profile’s time zone if left out' }),
});
export type NutritionTargetsQuery = z.output<typeof NutritionTargetsQuery>;

/** What the targets need but the user hasn't given yet. */
export const NutritionTargetInput = z
  .enum(['goal', 'birth_date', 'height', 'weight'])
  .meta({ id: 'NutritionTargetInput' });
export type NutritionTargetInput = z.output<typeof NutritionTargetInput>;

/** Upper bound of a day's active energy, as in the database check. */
export const MAX_DAILY_ACTIVE_KCAL = 20000;

/** The first day active energy is taken for. */
export const MIN_ACTIVE_ENERGY_DATE = '2000-01-01';

/** `YYYY-MM-DD` of tomorrow in UTC: no time zone is more than a day ahead of it. */
const tomorrowUtc = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/**
 * Body of `PUT /v1/nutrition/active-energy` (#496): Apple Health's all-day active energy per local day, today's as
 * the running total. Days already stored are replaced; days left out stay.
 */
export const DailyActiveEnergyUpload = z
  .strictObject({
    days: z
      .array(
        z
          .strictObject({
            date: z.iso
              .date()
              .refine((date) => date >= MIN_ACTIVE_ENERGY_DATE && date <= tomorrowUtc(), 'from 2000-01-01 to tomorrow')
              .meta({ description: 'The local day on the device, from 2000-01-01 to tomorrow (UTC)' }),
            kcal: z.number().min(0).max(MAX_DAILY_ACTIVE_KCAL).optional(),
            clearResting: z.boolean().optional(),
            restingKcal: z.number().positive().max(20000).optional().meta({
              description:
                'Resting energy for a completed local day with full HealthKit coverage. Omit when unavailable.',
            }),
          })
          .refine(
            (d) =>
              (d.kcal !== undefined || d.restingKcal !== undefined || d.clearResting === true) &&
              !(d.clearResting && d.restingKcal !== undefined),
            'Provide a total or explicitly clear resting energy',
          ),
      )
      .min(1)
      .max(31)
      .refine((days) => new Set(days.map((day) => day.date)).size === days.length, 'each date once'),
  })
  .meta({ id: 'DailyActiveEnergyUpload' });
export type DailyActiveEnergyUpload = z.output<typeof DailyActiveEnergyUpload>;

// Medication periods (#488): GLP-1 and similar medication with the effect on the kcal target the user chose for it.
// Special-category health data. The value lists and ranges match the database checks
// (packages/db/src/schema/medication.ts).

export const MedicationSubstance = z
  .enum(['semaglutide', 'tirzepatide', 'liraglutide', 'dulaglutide', 'other'])
  .meta({ id: 'MedicationSubstance', description: '`other` takes the name in `customSubstance`' });
export type MedicationSubstance = z.output<typeof MedicationSubstance>;

export const MedicationDoseUnit = z.enum(['mg', 'mcg']).meta({ id: 'MedicationDoseUnit' });
export type MedicationDoseUnit = z.output<typeof MedicationDoseUnit>;

export const MedicationFrequency = z.enum(['daily', 'weekly']).meta({ id: 'MedicationFrequency' });
export type MedicationFrequency = z.output<typeof MedicationFrequency>;

export const MedicationEffect = z.enum(['none', 'fixed', 'percent']).meta({
  id: 'MedicationEffect',
  description:
    'The effect on the day’s kcal target, chosen by the user: `none` only tracks the period, `fixed` adds `effectValue` kcal per day (−1500 to 1500), `percent` adds `effectValue` percent of the computed day target, training energy included (−50 to 50). The minimum intake still applies',
});
export type MedicationEffect = z.output<typeof MedicationEffect>;

/** The kcal and percent ranges of `effectValue`, as in the database check. */
export const MEDICATION_EFFECT_RANGES = { fixed: [-1500, 1500], percent: [-50, 50] } as const;

const medicationFields = {
  substance: MedicationSubstance,
  customSubstance: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .nullable()
    .default(null)
    .meta({ description: 'The substance’s name; set exactly when `substance` is `other`' }),
  startDate: z.iso.date().meta({ description: 'The first day, inclusive' }),
  endDate: z.iso.date().nullable().default(null).meta({ description: 'The last day, inclusive; null while ongoing' }),
  doseAmount: z.number().positive().max(10000),
  doseUnit: MedicationDoseUnit,
  frequency: MedicationFrequency,
  effect: MedicationEffect,
  effectValue: z
    .number()
    .nullable()
    .default(null)
    .meta({ description: 'kcal per day for `fixed`, percent for `percent`, null for `none`' }),
};

/** Body of `POST /v1/nutrition/medications` and `PUT /v1/nutrition/medications/{id}`: the whole period. */
export const MedicationPeriodData = z
  .strictObject(medicationFields)
  .superRefine((value, ctx) => {
    if ((value.substance === 'other') !== (value.customSubstance !== null))
      ctx.addIssue({ code: 'custom', path: ['customSubstance'], message: 'set exactly for `other`' });
    if (value.endDate !== null && value.endDate < value.startDate)
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'before startDate' });
    if (value.effect === 'none' ? value.effectValue !== null : !inEffectRange(value.effect, value.effectValue))
      ctx.addIssue({ code: 'custom', path: ['effectValue'], message: 'out of range for the effect' });
  })
  .meta({ id: 'MedicationPeriodData' });
export type MedicationPeriodData = z.output<typeof MedicationPeriodData>;

function inEffectRange(effect: 'fixed' | 'percent', value: number | null): boolean {
  const [min, max] = MEDICATION_EFFECT_RANGES[effect];
  return value !== null && value >= min && value <= max;
}

export const MedicationPeriod = z
  .object({
    id: z.uuid(),
    ...medicationFields,
    customSubstance: z.string().nullable(),
    endDate: z.iso.date().nullable(),
    effectValue: z.number().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'MedicationPeriod' });
export type MedicationPeriod = z.output<typeof MedicationPeriod>;

export const MedicationPeriodList = z
  .object({
    items: z
      .array(MedicationPeriod)
      .meta({ description: 'Newest start first; on the same start day the most recently changed first' }),
  })
  .meta({ id: 'MedicationPeriodList' });
export type MedicationPeriodList = z.output<typeof MedicationPeriodList>;

/**
 * How the day's kcal target is computed (#654), in whole kcal that add up:
 * `activity.basisKcal + activity.addedKcal = tdeeKcal` and
 * `tdeeKcal + goal.kcal + floor.addedKcal + medicationKcal = totalKcal`.
 */
export const NutritionTargetBreakdown = z
  .object({
    bmr: z
      .object({
        formula: z.enum(['mifflin_st_jeor', 'katch_mcardle']).meta({
          id: 'BmrFormula',
          description:
            '`mifflin_st_jeor`: 10·kg + 6.25·cm − 5·years + 5 (male) / −161 (female) / −78 (sex unknown); `katch_mcardle` (with a plausible body fat): 370 + 21.6 · lean mass in kg',
        }),
        sex: z.enum(['female', 'male']).nullable(),
        weightKg: z.number(),
        heightCm: z.number(),
        ageYears: z.int(),
        bodyFatPercent: z.number().nullable().meta({ description: 'Set exactly when the formula is `katch_mcardle`' }),
      })
      .meta({ description: 'The inputs of `bmrKcal`' }),
    activity: z.object({
      source: NutritionActivitySource,
      // Inline, not the `NutritionActivityLevel` ref: a nullable ref becomes `anyOf`, which the Swift generator drops.
      level: z
        .enum(NutritionActivityLevel.options)
        .nullable()
        .meta({ description: 'The goal’s level for `estimate`; null otherwise' }),
      basis: z.enum(['bmr', 'resting']).meta({
        id: 'NutritionEnergyBasis',
        description: 'What the activity energy is added to: BMR, or Apple Health resting energy (`measure` only)',
      }),
      basisKcal: z.int(),
      factor: z.number().nullable().meta({
        description:
          'The TDEE factor on the basis: the activity level’s for `estimate`, 1.2 for `measure` without activity data; null when the credited active energy is added instead',
      }),
      addedKcal: z.int().meta({ description: '`tdeeKcal − basisKcal`' }),
    }),
    goal: z.object({
      goal: NutritionGoalType,
      paceKgPerWeek: z.number(),
      kcal: z.int().meta({
        description: 'The goal’s daily delta: pace · 7700 kcal/kg ÷ 7, negative to lose; 0 for `maintain`',
      }),
    }),
    floor: z.object({
      kcal: z.int().meta({ description: 'The lowest allowed target: BMR, at least 1500 (male) / 1200 kcal' }),
      addedKcal: z.int().meta({
        description: 'What the floor raised the target by before the medication adjustment; 0 when it didn’t apply',
      }),
    }),
  })
  .meta({ id: 'NutritionTargetBreakdown' });
export type NutritionTargetBreakdown = z.output<typeof NutritionTargetBreakdown>;

export const DailyNutritionTarget = z
  .object({
    totalKcal: z.int().meta({
      description:
        'The day’s target: TDEE plus the goal’s daily delta plus the medication adjustment, never below BMR or the minimum intake',
    }),
    medicationKcal: z.int().meta({
      description:
        'What the active medication period’s effect changed in `totalKcal`, after the minimum intake; 0 without one',
    }),
    bmrKcal: z.int(),
    restingKcal: z.int().optional().meta({
      description:
        'Mean Apple Health resting energy from available complete days in the preceding week, when used instead of BMR.',
    }),
    tdeeKcal: z.int().meta({
      description:
        'Estimated from BMR and activity level, or resting energy (BMR fallback) plus credited activity. Without activity data the measured mode uses the resting basis × 1.2.',
    }),
    baseKcal: z.int().optional().meta({
      deprecated: true,
      description:
        'Deprecated (#496), for app versions before it: `totalKcal − trainingKcalAdded`. Optional since #515 so new app builds stop requiring it; still sent until the installed apps no longer need it, then removed',
    }),
    trainingKcal: z.int().optional().meta({
      deprecated: true,
      description:
        'Deprecated (#496), for app versions before it: the measured average active energy per day when the goal measures, otherwise 0. Optional since #515 so new app builds stop requiring it; still sent until the installed apps no longer need it, then removed',
    }),
    trainingKcalAdded: z.int().optional().meta({
      deprecated: true,
      description:
        'Deprecated (#496), for app versions before it: the credited measured active energy when the goal measures, otherwise 0. Optional since #515 so new app builds stop requiring it; still sent until the installed apps no longer need it, then removed',
    }),
    proteinG: z.int(),
    fatG: z.int(),
    carbsG: z.int(),
    proteinCapped: z.boolean().meta({
      description:
        'The custom protein target alone exceeded `totalKcal`, so protein was cut to fill `totalKcal` (fat and carbs 0). The macros never add up to more than `totalKcal`',
    }),
    breakdown: NutritionTargetBreakdown,
  })
  .meta({ id: 'DailyNutritionTarget' });
export type DailyNutritionTarget = z.output<typeof DailyNutritionTarget>;

/** The measured active energy behind a `measure` target (#496), in kcal. */
export const MeasuredActiveEnergy = z
  .object({
    windowDays: z.int().min(1).max(7),
    daysWithData: z.int().min(0).meta({ description: 'Days of the window with data; the others count as 0' }),
    todayKcal: z.int().nullable().meta({ description: 'The running total of the target’s day; null without data' }),
    averageKcal: z.int().nullable().meta({ description: 'Average per day over the window; null when no day has data' }),
    share: z.number().meta({ description: 'The goal’s credit share, 0–1' }),
    creditedKcal: z
      .int()
      .meta({ description: 'The part of the average added to the resting basis; 0 when no day has data' }),
  })
  .meta({ id: 'MeasuredActiveEnergy' });
export type MeasuredActiveEnergy = z.output<typeof MeasuredActiveEnergy>;

/** `GET /v1/nutrition/targets`: the day's targets, or what is missing to compute them. */
export const NutritionTargets = z
  .object({
    date: z.iso.date(),
    missing: z.array(NutritionTargetInput).meta({ description: 'Empty exactly when `target` is there' }),
    target: DailyNutritionTarget.optional().meta({ description: 'Left out while anything is `missing`' }),
    weightKg: z.number().nullable().meta({ description: 'The latest weight on or before the day' }),
    bodyFatPercent: z
      .number()
      .nullable()
      .meta({ description: 'The latest body fat on or before the day; switches BMR to Katch–McArdle' }),
    trainingSessions: z.int().min(0).optional().meta({
      deprecated: true,
      description:
        'Deprecated (#496), for app versions before it: always 0. Optional since #515 so new app builds stop requiring it; still sent until the installed apps no longer need it, then removed',
    }),
    activeEnergy: MeasuredActiveEnergy.optional().meta({
      description: 'The measured active energy when the goal’s activity source is `measure`; left out otherwise',
    }),
    medication: MedicationPeriod.optional().meta({
      description:
        'The medication period active on the day (the latest start wins, then the most recently changed); left out without one',
    }),
  })
  .meta({ id: 'NutritionTargets' });
export type NutritionTargets = z.output<typeof NutritionTargets>;
