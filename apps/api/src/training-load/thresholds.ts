import type { Transaction } from '@enduva/db';
import { estimateThresholds, type ThresholdKey, type Thresholds } from '@enduva/domain';
import { sql } from 'drizzle-orm';

// A user's thresholds on a given day (ADR-0006 → Threshold auto-estimation), from `app.user_thresholds` and the
// profile's birth date.

/** `app.user_thresholds` column of each threshold, in the fixed order of the fingerprint. */
export const THRESHOLD_COLUMNS = {
  hrMax: 'hr_max',
  hrRest: 'hr_rest',
  lthr: 'lthr',
  thresholdSpeedMps: 'threshold_speed_mps',
  cssMps: 'css_mps',
} as const satisfies Record<ThresholdKey, string>;

const KEYS = Object.keys(THRESHOLD_COLUMNS) as ThresholdKey[];

/** A `user_thresholds` row; null values are not set. */
export type ThresholdRow = Readonly<Partial<Record<ThresholdKey, number | null>>> & {
  readonly source: 'auto' | 'user';
  /** `YYYY-MM-DD` */
  readonly validFrom: string;
};

/** Full years from `birthDate` to `date`, both `YYYY-MM-DD`. */
export function ageOn(birthDate: string, date: string): number {
  const years = Number(date.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return date.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

/**
 * The thresholds on `date`: each value from the latest `user` row valid then that sets it, else the latest such
 * `auto` row, else the age-based estimate (HRmax by Tanaka, LTHR as a share of the reference HRmax). Every value not
 * set by the user is listed in `estimated`.
 */
export function resolveThresholds(rows: readonly ThresholdRow[], date: string, birthDate?: string | null): Thresholds {
  const latest = (source: ThresholdRow['source']) => {
    const out: Partial<Record<ThresholdKey, number>> = {};
    const valid = rows.filter((r) => r.source === source && r.validFrom <= date);
    for (const row of valid.sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1)))
      for (const key of KEYS) if (row[key] != null) out[key] = row[key];
    return out;
  };
  const own = latest('user');
  const auto = latest('auto');
  const byAge = estimateThresholds(birthDate == null ? {} : { ageYears: ageOn(birthDate, date) }, own);
  const out: { -readonly [K in keyof Thresholds]: Thresholds[K] } = {};
  const estimated: ThresholdKey[] = [];
  for (const key of KEYS) {
    const value = own[key] ?? auto[key] ?? byAge[key];
    if (value === undefined) continue;
    out[key] = value;
    if (own[key] === undefined) estimated.push(key);
  }
  if (estimated.length > 0) out.estimated = estimated;
  return out;
}

/** Canonical JSON of thresholds: `activity_load.thresholds_version`, so a row computed with other values is stale. */
export function thresholdsVersion(thresholds: Thresholds): string {
  return JSON.stringify(
    KEYS.filter((key) => thresholds[key] !== undefined).map((key) => [
      key,
      thresholds[key],
      thresholds.estimated?.includes(key) === true,
    ]),
  );
}

/** The thresholds of the transaction's user on `date` (`YYYY-MM-DD`). */
export async function thresholdsOn(tx: Transaction, date: string): Promise<Thresholds> {
  const { rows } = await tx.execute<ThresholdRow>(
    sql`select source, valid_from::text as "validFrom", hr_max as "hrMax", hr_rest as "hrRest", lthr,
               threshold_speed_mps as "thresholdSpeedMps", css_mps as "cssMps"
        from app.user_thresholds where user_id = app.current_user_id() and valid_from <= ${date}::date`,
  );
  const profile = await tx.execute<{ birth_date: string | null }>(
    sql`select birth_date::text from app.profiles where user_id = app.current_user_id()`,
  );
  return resolveThresholds(rows, date, profile.rows[0]?.birth_date);
}
