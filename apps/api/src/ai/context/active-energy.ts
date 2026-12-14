// The active-energy block of an AI context (#520): the measured daily active energy from Apple Health (#496), averaged
// over the last week and the last four, to compare intake with expenditure. Part of the nutrition picture, so it is
// sent only with the `ai_nutrition` consent, like the nutrition block. Load it in the egress transaction (egress.ts).
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { round } from './round.js';

/** Windows, in days up to the reference day. */
export const ACTIVE_ENERGY_DAYS = [7, 28] as const;

export interface ActiveEnergyWindow {
  readonly days: number;
  /** Days with a measured total. */
  readonly daysMeasured: number;
  /** Mean kcal per measured day. */
  readonly avgKcal: number;
}

/**
 * The windows up to `day` (`YYYY-MM-DD`) with a measured day. Undefined without the `ai_nutrition` consent or without
 * any measurement in the longest window.
 */
export async function activeEnergyContext(
  tx: Transaction,
  scope: { readonly day: string },
): Promise<ActiveEnergyWindow[] | undefined> {
  if (!(await hasActiveConsent(tx, 'ai_nutrition'))) return undefined;
  const { rows } = await tx.execute<{ days: number; measured: number; avg: number | null }>(
    sql`select d.days, count(e.kcal)::int as measured, avg(e.kcal)::float8 as avg
        from (values ${sql.join(
          ACTIVE_ENERGY_DAYS.map((d) => sql`(${d}::int)`),
          sql`, `,
        )}) as d(days)
          left join app.daily_active_energy e on e.user_id = app.current_user_id()
            and e.day <= ${scope.day}::date and e.day > ${scope.day}::date - d.days
        group by d.days order by d.days`,
  );
  const windows = rows
    .filter((row) => row.measured > 0)
    .map((row) => ({ days: row.days, daysMeasured: row.measured, avgKcal: round(row.avg, 0)! }));
  return windows.length === 0 ? undefined : windows;
}
