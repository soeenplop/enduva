import type { Transaction } from '@enduva/db';
import {
  estimateThresholds,
  type LoadModel,
  type LoadOptions,
  type Sex,
  type ThresholdKey,
  type Thresholds,
} from '@enduva/domain';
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
  readonly source: 'auto' | 'user' | 'apple_health';
  /** `YYYY-MM-DD` */
  readonly validFrom: string;
  readonly hrZoneBoundaries?: readonly number[] | null;
};

/** Resolved thresholds on a date, including user-set heart-rate zone boundaries when present. */
export interface ResolvedThresholds extends Thresholds {
  readonly hrZoneBoundaries?: readonly number[];
}

/** Full years from `birthDate` to `date`, both `YYYY-MM-DD`. */
export function ageOn(birthDate: string, date: string): number {
  const years = Number(date.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return date.slice(5) < birthDate.slice(5) ? years - 1 : years;
}

/**
 * The thresholds on `date`: each value from the latest `user` row valid then that sets it, else the latest such
 * `auto` row, else the age-based estimate (HRmax by Tanaka, LTHR as a share of the reference HRmax). Every value not
 * set by the user is listed in `estimated`. Custom heart-rate zone boundaries come from the latest `user` row that sets
 * them, then the latest Apple Health reading. Neither source changes the scalar estimates.
 */
export function resolveThresholds(
  rows: readonly ThresholdRow[],
  date: string,
  birthDate?: string | null,
): ResolvedThresholds {
  const latest = (source: ThresholdRow['source']) => {
    const out: Partial<Record<ThresholdKey, number>> = {};
    let hrZoneBoundaries: readonly number[] | undefined;
    const valid = rows.filter((r) => r.source === source && r.validFrom <= date);
    for (const row of valid.sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1))) {
      for (const key of KEYS) if (row[key] != null) out[key] = row[key];
      if (source !== 'auto' && row.hrZoneBoundaries != null) hrZoneBoundaries = row.hrZoneBoundaries;
    }
    return { values: out, hrZoneBoundaries };
  };
  const { values: own, hrZoneBoundaries: manual } = latest('user');
  const hrZoneBoundaries = manual ?? latest('apple_health').hrZoneBoundaries;
  const { values: auto } = latest('auto');
  const byAge = estimateThresholds(birthDate == null ? {} : { ageYears: ageOn(birthDate, date) }, own);
  const out: { -readonly [K in keyof ResolvedThresholds]: ResolvedThresholds[K] } = {};
  const estimated: ThresholdKey[] = [];
  for (const key of KEYS) {
    const value = own[key] ?? auto[key] ?? byAge[key];
    if (value === undefined) continue;
    out[key] = value;
    if (own[key] === undefined) estimated.push(key);
  }
  if (hrZoneBoundaries !== undefined) out.hrZoneBoundaries = hrZoneBoundaries;
  if (estimated.length > 0) out.estimated = estimated;
  return out;
}

/**
 * Version of the load rules. Bumped whenever a change computes activity loads differently from the same inputs (#699:
 * TRIMP^exp, hrTSS for runs; #707: average heart rate for streams with too few samples), so every row of an older version is stale for the recompute job.
 */
export const LOAD_RULES_VERSION = 3;

/** How the user's sessions are scored: their load model and, for TRIMP^exp, their sex (`app.profiles`). */
export interface LoadSettings extends LoadOptions {
  readonly model: LoadModel;
  readonly sex: Sex | null;
}

/**
 * Canonical JSON of what an activity load depends on besides the activity: `activity_load.thresholds_version`, so a
 * row computed with other thresholds, another model or sex, or older rules is stale. Rows from before #699 hold a bare
 * array and are always stale.
 */
export function thresholdsVersion(thresholds: Thresholds, settings: LoadSettings): string {
  return JSON.stringify({
    rules: LOAD_RULES_VERSION,
    model: settings.model,
    // The sex only matters for TRIMP^exp's coefficients.
    ...(settings.model === 'trimp' ? { sex: settings.sex } : {}),
    thresholds: KEYS.filter((key) => thresholds[key] !== undefined).map((key) => [
      key,
      thresholds[key],
      thresholds.estimated?.includes(key) === true,
    ]),
  });
}

/** The load model and sex of the transaction's user. */
export async function loadSettings(tx: Transaction): Promise<LoadSettings> {
  const { rows } = await tx.execute<{ load_model: LoadModel; sex: Sex | null }>(
    sql`select load_model, sex from app.profiles where user_id = app.current_user_id()`,
  );
  return { model: rows[0]?.load_model ?? 'trimp', sex: rows[0]?.sex ?? null };
}

/** The thresholds of the transaction's user on `date` (`YYYY-MM-DD`). */
export async function thresholdsOn(tx: Transaction, date: string): Promise<ResolvedThresholds> {
  const { rows } = await tx.execute<ThresholdRow>(
    sql`select source, valid_from::text as "validFrom", hr_max as "hrMax", hr_rest as "hrRest", lthr,
               threshold_speed_mps as "thresholdSpeedMps", css_mps as "cssMps",
               hr_zone_boundaries as "hrZoneBoundaries"
        from app.user_thresholds where user_id = app.current_user_id() and valid_from <= ${date}::date`,
  );
  const profile = await tx.execute<{ birth_date: string | null }>(
    sql`select birth_date::text from app.profiles where user_id = app.current_user_id()`,
  );
  return resolveThresholds(rows, date, profile.rows[0]?.birth_date);
}
