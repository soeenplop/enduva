// The medication block of an AI context (#520): the user's medication periods (#488) around a day, as context only:
// substance class, dose, period and the kcal effect the user configured. Only with the `ai_nutrition` consent
// besides the feature's own, like the nutrition block. The name of an `other` substance is free text and never sent.
// Analyses must not advise on medication (docs/privacy/ai-data-flows.md).
//
// Load it in the egress transaction (`runPrompt`'s `loadInput`): the consent check locks the consent row there, so a
// withdrawal waits for the call and no call after it includes the block (egress.ts).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { round } from './round.js';

/** Periods that ended more than this many days before the reference day are left out. */
export const MEDICATION_DAYS = 90;
/** Most periods. */
export const MEDICATION_MAX_PERIODS = 3;

export interface MedicationPeriodContext {
  /** The substance (`semaglutide`, `tirzepatide`, …); `other` for one the user named. */
  readonly substance: string;
  readonly dose: number;
  readonly doseUnit: 'mg' | 'mcg';
  readonly frequency: 'daily' | 'weekly';
  /** Days from the period's start to the reference day. */
  readonly startedDaysBefore: number;
  /** Days from its last day to the reference day; null while ongoing (also if it ends after the reference day). */
  readonly endedDaysBefore: number | null;
  /** The change to the daily kcal target the user configured: kcal per day, percent of the target, or none. */
  readonly kcalEffect:
    | { readonly kind: 'none' }
    | { readonly kind: 'fixed'; readonly kcalPerDay: number }
    | { readonly kind: 'percent'; readonly percent: number };
}

export interface MedicationContext {
  /** Newest start first. */
  readonly periods: readonly MedicationPeriodContext[];
}

/**
 * The periods that started on or before `day` (`YYYY-MM-DD`) and are ongoing or ended at most `MEDICATION_DAYS`
 * before it. Undefined without the `ai_nutrition` consent or without such a period.
 */
export async function medicationContext(
  tx: Transaction,
  scope: { readonly day: string },
): Promise<MedicationContext | undefined> {
  if (!(await hasActiveConsent(tx, 'ai_nutrition'))) return undefined;
  const { rows } = await tx.execute<{
    substance: string;
    dose_amount: number;
    dose_unit: 'mg' | 'mcg';
    frequency: 'daily' | 'weekly';
    started_days_before: number;
    ended_days_before: number | null;
    effect: 'none' | 'fixed' | 'percent';
    effect_value: number | null;
  }>(
    sql`select substance, dose_amount, dose_unit, frequency,
               (${scope.day}::date - start_date) as started_days_before,
               case when end_date < ${scope.day}::date then ${scope.day}::date - end_date end as ended_days_before,
               effect, effect_value
        from app.medication_periods
        where user_id = app.current_user_id() and start_date <= ${scope.day}::date
          and (end_date is null or end_date >= ${scope.day}::date - ${MEDICATION_DAYS}::int)
        order by start_date desc, id limit ${MEDICATION_MAX_PERIODS}`,
  );
  if (rows.length === 0) return undefined;
  return {
    periods: rows.map((row) => ({
      substance: row.substance,
      dose: round(row.dose_amount, 3)!,
      doseUnit: row.dose_unit,
      frequency: row.frequency,
      startedDaysBefore: row.started_days_before,
      endedDaysBefore: row.ended_days_before,
      kcalEffect:
        row.effect === 'fixed'
          ? { kind: 'fixed', kcalPerDay: round(row.effect_value, 0) ?? 0 }
          : row.effect === 'percent'
            ? { kind: 'percent', percent: round(row.effect_value, 1) ?? 0 }
            : { kind: 'none' },
    })),
  };
}
