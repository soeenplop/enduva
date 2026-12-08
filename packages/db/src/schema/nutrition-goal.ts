import { sql } from 'drizzle-orm';
import { check, date, doublePrecision, primaryKey, smallint, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Nutrition goal (task 3.5, 03-domain-model → Nutrition): one row per user, the input of the daily kcal and macro
// targets. Body data (sex, birth date, height) stays on the profile and weight in the body metrics; the targets are
// computed per request, not stored. Row-level security, grants and triggers are hand-written SQL in
// supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const nutritionGoalTypes = ['lose', 'maintain', 'gain'] as const;
export const nutritionActivityLevels = ['sedentary', 'light', 'moderate', 'active', 'very_active'] as const;
export const nutritionActivitySources = ['estimate', 'measure'] as const;
/** Deprecated (#496): the pre-#496 modes, kept until the contract step drops `dynamic_mode`. */
export const nutritionDynamicModes = ['off', 'partial', 'full'] as const;

export const nutritionGoals = app.table(
  'nutrition_goals',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    goal: text('goal', { enum: nutritionGoalTypes }).notNull(),
    /** Magnitude in kg/week; 0 for `maintain`. */
    paceKgPerWeek: doublePrecision('pace_kg_per_week').notNull(),
    /** Where the activity energy comes from (#496): the activity level or Apple Health's active energy. */
    activitySource: text('activity_source', { enum: nutritionActivitySources }).notNull().default('estimate'),
    /** Used only for `estimate`; kept while measuring so switching back restores it. */
    activityLevel: text('activity_level', { enum: nutritionActivityLevels }).notNull(),
    /** Share of the measured active energy credited, 0–1 in 0.1 steps; used only for `measure`. */
    activeEnergyShare: doublePrecision('active_energy_share').notNull().default(0.7),
    /** Days of the measured active energy's averaging window (today and the n − 1 before); used only for `measure`. */
    activeEnergyWindowDays: smallint('active_energy_window_days').notNull().default(7),
    /**
     * Deprecated (#496): the pre-#496 mode, kept until the old API is gone and written by the new one from the
     * activity source (estimate → off, measure → partial or full at share 1). Dropped in the contract step.
     */
    dynamicMode: text('dynamic_mode', { enum: nutritionDynamicModes }).notNull(),
    /** Deprecated (#496): the pre-#496 share, written as `active_energy_share`. Dropped in the contract step. */
    trainingEnergyFactor: doublePrecision('training_energy_factor'),
    /** Custom protein in g per kg body weight; null uses the default. */
    proteinGPerKg: doublePrecision('protein_g_per_kg'),
    /** Custom share of kcal from fat, 0–1; null uses the default. */
    fatShare: doublePrecision('fat_share'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('nutrition_goals_goal_check', sql`${t.goal} in (${inList(nutritionGoalTypes)})`),
    check('nutrition_goals_pace_check', sql`${t.paceKgPerWeek} between 0 and 1`),
    check('nutrition_goals_activity_level_check', sql`${t.activityLevel} in (${inList(nutritionActivityLevels)})`),
    check('nutrition_goals_dynamic_mode_check', sql`${t.dynamicMode} in (${inList(nutritionDynamicModes)})`),
    check('nutrition_goals_training_energy_factor_check', sql`${t.trainingEnergyFactor} between 0 and 1`),
    check('nutrition_goals_activity_source_check', sql`${t.activitySource} in (${inList(nutritionActivitySources)})`),
    check('nutrition_goals_active_energy_share_check', sql`${t.activeEnergyShare} between 0 and 1`),
    check('nutrition_goals_active_energy_window_check', sql`${t.activeEnergyWindowDays} between 1 and 7`),
    check('nutrition_goals_protein_check', sql`${t.proteinGPerKg} between 0.5 and 4`),
    check('nutrition_goals_fat_share_check', sql`${t.fatShare} between 0.1 and 0.6`),
  ],
);

// Daily active energy (#496): the user's all-day active kcal per local day, as Apple Health totals it (steps,
// everyday movement and workouts; Enduva's own samples excluded). The app pushes the totals of the last days, today's
// as a running total, and the targets average them when the goal measures activity energy. Health data: written only
// with the health_data consent, exported and deleted with the account.
export const dailyActiveEnergy = app.table(
  'daily_active_energy',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    /** The local day in the user's time zone on the device. */
    day: date('day', { mode: 'string' }).notNull(),
    kcal: doublePrecision('kcal').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day] }),
    check('daily_active_energy_kcal_check', sql`${t.kcal} between 0 and 20000`),
  ],
);
