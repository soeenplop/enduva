import { sql } from 'drizzle-orm';
import { check, doublePrecision, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
    activityLevel: text('activity_level', { enum: nutritionActivityLevels }).notNull(),
    dynamicMode: text('dynamic_mode', { enum: nutritionDynamicModes }).notNull(),
    /** Share of training energy added in `partial` mode, 0–1; null uses the default. */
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
    check('nutrition_goals_protein_check', sql`${t.proteinGPerKg} between 0.5 and 4`),
    check('nutrition_goals_fat_share_check', sql`${t.fatShare} between 0.1 and 0.6`),
  ],
);
