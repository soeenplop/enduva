import { sql } from 'drizzle-orm';
import { check, date, doublePrecision, index, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import { profiles } from './account.js';
import { app } from './app.js';

// Medication periods (#488, 03-domain-model → Nutrition): GLP-1 and similar medication the user takes, with the
// effect on the daily kcal target the user chose for it (Enduva gives no medical recommendation). Special-category
// health data: written only with the health_data consent, exported and deleted with the account. Row-level
// security, grants and triggers are hand-written SQL in supabase/migrations.

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const inList = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(', '));

export const medicationSubstances = ['semaglutide', 'tirzepatide', 'liraglutide', 'dulaglutide', 'other'] as const;
export const medicationDoseUnits = ['mg', 'mcg'] as const;
export const medicationFrequencies = ['daily', 'weekly'] as const;
export const medicationEffects = ['none', 'fixed', 'percent'] as const;

export const medicationPeriods = app.table(
  'medication_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => profiles.userId, { onDelete: 'cascade' }),
    substance: text('substance', { enum: medicationSubstances }).notNull(),
    /** The substance's name when `substance` is `other`, null otherwise. */
    customSubstance: text('custom_substance'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    /** Inclusive; null while ongoing. */
    endDate: date('end_date', { mode: 'string' }),
    doseAmount: doublePrecision('dose_amount').notNull(),
    doseUnit: text('dose_unit', { enum: medicationDoseUnits }).notNull(),
    frequency: text('frequency', { enum: medicationFrequencies }).notNull(),
    effect: text('effect', { enum: medicationEffects }).notNull(),
    /** kcal per day for `fixed`, percent of the computed target for `percent`, null for `none`. */
    effectValue: doublePrecision('effect_value'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('medication_periods_user_id_idx').on(t.userId, t.startDate),
    check('medication_periods_substance_check', sql`${t.substance} in (${inList(medicationSubstances)})`),
    check(
      'medication_periods_custom_substance_check',
      sql`(${t.substance} = 'other') = (${t.customSubstance} is not null)
        and (${t.customSubstance} is null or length(btrim(${t.customSubstance})) between 1 and 80
          and length(${t.customSubstance}) <= 80)`,
    ),
    check('medication_periods_dates_check', sql`${t.endDate} is null or ${t.endDate} >= ${t.startDate}`),
    check('medication_periods_dose_amount_check', sql`${t.doseAmount} > 0 and ${t.doseAmount} <= 10000`),
    check('medication_periods_dose_unit_check', sql`${t.doseUnit} in (${inList(medicationDoseUnits)})`),
    check('medication_periods_frequency_check', sql`${t.frequency} in (${inList(medicationFrequencies)})`),
    check(
      'medication_periods_effect_check',
      sql`case ${t.effect}
        when 'none' then ${t.effectValue} is null
        when 'fixed' then coalesce(${t.effectValue} between -1500 and 1500, false)
        when 'percent' then coalesce(${t.effectValue} between -50 and 50, false)
        else false end`,
    ),
  ],
);
