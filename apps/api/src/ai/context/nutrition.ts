// The nutrition block of an AI context (#518): daily aggregates of the last days (energy vs target, protein per kg,
// carbohydrates), only if the user has the `ai_nutrition` consent besides the feature's own. Aggregates only: no food
// names, meals or times. An active medication period shows only as an adjusted energy target, never the substance.
//
// Load it in the egress transaction (`runPrompt`'s `loadInput`): the consent check locks the consent row there, so a
// withdrawal waits for the call and no call after it includes the block (egress.ts).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { nutritionTargetsOn } from '../../nutrition/targets.js';
import { round } from './round.js';

/** Days of nutrition, the reference day included. */
export const NUTRITION_DAYS = 7;

type N = number | null;

/**
 * A day's logged totals. The diary may be incomplete (`mealsLogged`, `entries` tell how much was logged), and the
 * reference day's totals include food eaten after the session.
 */
export interface NutritionDay {
  /** 0: the reference day, 1: the day before, … */
  readonly daysBefore: number;
  /** Distinct meals (breakfast, lunch, dinner, snack) with an entry. */
  readonly mealsLogged: number;
  readonly entries: number;
  readonly kcal: number;
  /** Null without a complete goal and profile (no target to compare with). */
  readonly targetKcal: N;
  readonly proteinG: number;
  readonly targetProteinG: N;
  readonly proteinGPerKg: N;
  readonly carbsG: number;
  readonly targetCarbsG: N;
}

export interface NutritionContext {
  /** Logged days only, newest first. */
  readonly days: readonly NutritionDay[];
  /** An active medication period lowered or raised the energy target on one of the days. */
  readonly kcalTargetAdjustedForMedication?: true;
}

/** A day's logged totals as queried: kcal and grams. */
export type LoggedDay = {
  date: string;
  days_before: number;
  meals: number;
  entries: number;
  kcal: number;
  protein: number;
  carbs: number;
  fat: number;
  /** The nutrients at least one entry doesn't know, by diary key: their totals are too low. */
  unknown: string[];
};

/** The days with an entry among the `days` up to `day`, newest first. Checks no consent: the caller does. */
export async function loggedDays(
  tx: Transaction,
  scope: { readonly day: string; readonly days: number },
): Promise<LoggedDay[]> {
  const { rows } = await tx.execute<LoggedDay>(
    sql`select date::text, (${scope.day}::date - date) as days_before, count(distinct meal)::int as meals,
               count(*)::int as entries,
               coalesce(sum((nutrients->>'energyKcal')::float8), 0)::float8 as kcal,
               coalesce(sum((nutrients->>'protein')::float8), 0)::float8 as protein,
               coalesce(sum((nutrients->>'carbohydrate')::float8), 0)::float8 as carbs,
               coalesce(sum((nutrients->>'fat')::float8), 0)::float8 as fat,
               array_remove(array[
                 case when count(nutrients->>'energyKcal') < count(*) then 'energyKcal' end,
                 case when count(nutrients->>'protein') < count(*) then 'protein' end,
                 case when count(nutrients->>'carbohydrate') < count(*) then 'carbohydrate' end,
                 case when count(nutrients->>'fat') < count(*) then 'fat' end], null) as unknown
        from app.diary_entries
        where deleted_at is null and date <= ${scope.day}::date
          and date > ${scope.day}::date - ${scope.days}::int
        group by date order by date desc`,
  );
  return rows;
}

/**
 * The logged days among the `days` (default `NUTRITION_DAYS`) up to `day` (`YYYY-MM-DD`). Undefined without the
 * `ai_nutrition` consent or without a logged day.
 */
export async function nutritionContext(
  tx: Transaction,
  scope: { readonly day: string; readonly days?: number | undefined },
): Promise<NutritionContext | undefined> {
  if (!(await hasActiveConsent(tx, 'ai_nutrition'))) return undefined;
  const rows = await loggedDays(tx, { day: scope.day, days: scope.days ?? NUTRITION_DAYS });
  if (rows.length === 0) return undefined;
  let medication = false;
  const days: NutritionDay[] = [];
  for (const row of rows) {
    const targets = await nutritionTargetsOn(tx, row.date);
    if ((targets.target?.medicationKcal ?? 0) !== 0) medication = true;
    days.push({
      daysBefore: row.days_before,
      mealsLogged: row.meals,
      entries: row.entries,
      kcal: round(row.kcal, 0)!,
      targetKcal: targets.target?.totalKcal ?? null,
      proteinG: round(row.protein, 0)!,
      targetProteinG: targets.target?.proteinG ?? null,
      proteinGPerKg: targets.weightKg === null ? null : round(row.protein / targets.weightKg, 1),
      carbsG: round(row.carbs, 0)!,
      targetCarbsG: targets.target?.carbsG ?? null,
    });
  }
  return { days, ...(medication ? { kcalTargetAdjustedForMedication: true as const } : {}) };
}
