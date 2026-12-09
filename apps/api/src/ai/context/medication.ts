// The medication block of an AI context (#520): the user's medication periods (#488) of the last days, as context for
// weight, appetite and the energy target only. Sent only with the `ai_nutrition` consent besides the feature's own,
// like the nutrition block it explains. The substance comes from the fixed list: a custom substance's name (the user's
// own text) is never sent, it shows as `other`.
//
// Load it in the egress transaction (`runPrompt`'s `loadInput`): the consent check locks the consent row there, so a
// withdrawal waits for the call and no call after it includes the block (egress.ts).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { round } from './round.js';

/** Periods that were active at some point in this many days up to the reference day. */
export const MEDICATION_DAYS = 90;
/** Most periods, newest start first. */
export const MEDICATION_MAX_PERIODS = 5;

export interface MedicationPeriodContext {
  /** From the fixed list (`semaglutide`, `tirzepatide`, …, `other`). */
  readonly substance: string;
  readonly dose: number;
  readonly doseUnit: string;
  readonly frequency: string;
  /** Days from the start to the reference day. */
  readonly startedDaysAgo: number;
  /** Days from the (inclusive) end to the reference day; null while ongoing. */
  readonly endedDaysAgo: number | null;
  /** The effect on the daily energy target the user configured: none, a fixed kcal change or a percent change. */
  readonly kcalEffect: 'none' | 'fixed' | 'percent';
  /** kcal per day for `fixed`, percent for `percent`, null for `none`. */
  readonly kcalEffectValue: number | null;
}

/**
 * The periods active at some point in the `days` (default `MEDICATION_DAYS`) up to `day` (`YYYY-MM-DD`). Undefined
 * without the `ai_nutrition` consent or without such a period.
 */
export async function medicationContext(
  tx: Transaction,
  scope: { readonly day: string; readonly days?: number | undefined },
): Promise<MedicationPeriodContext[] | undefined> {
  if (!(await hasActiveConsent(tx, 'ai_nutrition'))) return undefined;
  const { rows } = await tx.execute<{
    substance: string;
    dose_amount: number;
    dose_unit: string;
    frequency: string;
    started_days_ago: number;
    ended_days_ago: number | null;
    effect: 'none' | 'fixed' | 'percent';
    effect_value: number | null;
  }>(
    sql`select substance, dose_amount, dose_unit, frequency, (${scope.day}::date - start_date) as started_days_ago,
               (${scope.day}::date - end_date) as ended_days_ago, effect, effect_value
        from app.medication_periods
        where user_id = app.current_user_id() and start_date <= ${scope.day}::date
          and (end_date is null or end_date > ${scope.day}::date - ${scope.days ?? MEDICATION_DAYS}::int)
        order by start_date desc, updated_at desc, id
        limit ${MEDICATION_MAX_PERIODS}`,
  );
  if (rows.length === 0) return undefined;
  return rows.map((row) => ({
    substance: row.substance,
    dose: round(row.dose_amount, 3)!,
    doseUnit: row.dose_unit,
    frequency: row.frequency,
    startedDaysAgo: row.started_days_ago,
    // An end after the reference day is still ongoing on it.
    endedDaysAgo: row.ended_days_ago === null || row.ended_days_ago < 0 ? null : row.ended_days_ago,
    kcalEffect: row.effect,
    kcalEffectValue: round(row.effect_value, 0),
  }));
}
