import * as z from 'zod';

// Nutrition goal and daily targets (task 3.5, 03-domain-model → Nutrition). The goal is one row per user, REST only
// (not a synced entity); the targets are computed per request with the domain's `dailyTarget` (task 3.4). The value
// lists and ranges match the database checks (packages/db/src/schema/nutrition-goal.ts).

export const NutritionGoalType = z.enum(['lose', 'maintain', 'gain']).meta({ id: 'NutritionGoalType' });
export type NutritionGoalType = z.output<typeof NutritionGoalType>;

export const NutritionActivityLevel = z
  .enum(['sedentary', 'light', 'moderate', 'active', 'very_active'])
  .meta({ id: 'NutritionActivityLevel', description: 'Daily life, with exercise (dynamic mode off) or without it' });
export type NutritionActivityLevel = z.output<typeof NutritionActivityLevel>;

export const NutritionDynamicMode = z.enum(['off', 'partial', 'full']).meta({
  id: 'NutritionDynamicMode',
  description:
    'How the day’s training energy enters the target: `off` not at all (the activity level includes exercise), `partial` scaled by `trainingEnergyFactor` (default 0.5), `full` completely',
});
export type NutritionDynamicMode = z.output<typeof NutritionDynamicMode>;

/** Body of `PUT /v1/nutrition/goal`: the whole goal. Optional fields left out or null use the defaults. */
export const NutritionGoalData = z
  .strictObject({
    goal: NutritionGoalType,
    paceKgPerWeek: z
      .number()
      .min(0)
      .max(1)
      .meta({ description: 'Weight change per week in kg, a magnitude; ignored for `maintain`' }),
    activityLevel: NutritionActivityLevel,
    dynamicMode: NutritionDynamicMode,
    trainingEnergyFactor: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .default(null)
      .meta({ description: 'Share of training energy added in `partial` mode; null is 0.5' }),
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
  .object({ ...NutritionGoalData.shape, updatedAt: z.iso.datetime() })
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

export const DailyNutritionTarget = z
  .object({
    totalKcal: z.int().meta({ description: 'The day’s target: `baseKcal + trainingKcalAdded`' }),
    baseKcal: z.int().meta({ description: 'TDEE plus the goal’s daily delta, never below BMR or the minimum intake' }),
    bmrKcal: z.int(),
    trainingKcal: z.int().meta({ description: 'Active energy of the day’s activities and strength workouts' }),
    trainingKcalAdded: z.int().meta({ description: 'The part of `trainingKcal` the dynamic mode adds' }),
    proteinG: z.int(),
    fatG: z.int(),
    carbsG: z.int(),
    proteinCapped: z.boolean().meta({
      description:
        'The custom protein target alone exceeded `totalKcal`, so protein was cut to fill `totalKcal` (fat and carbs 0). The macros never add up to more than `totalKcal`',
    }),
  })
  .meta({ id: 'DailyNutritionTarget' });
export type DailyNutritionTarget = z.output<typeof DailyNutritionTarget>;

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
    trainingSessions: z.int().min(0).meta({ description: 'Activities and workouts of the day with an energy value' }),
  })
  .meta({ id: 'NutritionTargets' });
export type NutritionTargets = z.output<typeof NutritionTargets>;
