// The training-load block of an AI context (#518): CTL/ATL/TSB on a day and its trend, VO2max and its trend, and the
// thresholds in force (ADR-0006). Not tied to one activity: the day is a session's local day, or today (#520).
import { formBands, formState, type FormState } from '@enduva/domain';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { loadSettings, thresholdsOn } from '../../training-load/thresholds.js';
import { formatPace } from './pace.js';
import { round } from './round.js';

/** The thresholds the model gets as a pace, under their model names (`estimated` lists those names). */
const MODEL_THRESHOLD_KEYS: Readonly<Record<string, string>> = { thresholdSpeedMps: 'thresholdPace', cssMps: 'css' };

/** The days before `day` the load trend is read at. */
export const LOAD_TREND_DAYS = [0, 7, 28] as const;
/** The VO2max trend compares with the latest value this many days earlier. */
export const VO2MAX_TREND_DAYS = 56;

type N = number | null;

export interface LoadPoint {
  readonly daysBefore: number;
  /** Fitness (42-day average load). */
  readonly ctl: number;
  /** Fatigue (7-day average load). */
  readonly atl: number;
  /** Form: CTL − ATL of the day before. */
  readonly tsb: number;
}

/** How the legends name each load model's scale. */
export const LOAD_SCALE_NAMES = { trimp: 'TRIMP^exp', tss: 'TSS' } as const;

export interface TrainingLoadContext {
  /** The scale of every load, CTL, ATL and TSB in the context (#699); set with `load`. */
  readonly scale?: (typeof LOAD_SCALE_NAMES)[keyof typeof LOAD_SCALE_NAMES];
  readonly startingForm?: FormState;
  readonly nextDayForm?: FormState;
  /** Exact values on each of `LOAD_TREND_DAYS` before the day; the first includes the day's sessions once computed. */
  readonly load?: readonly LoadPoint[];
  /** ml/kg/min: the latest value (device or estimate) and the latest `VO2MAX_TREND_DAYS` days earlier. */
  readonly vo2max?: { readonly current: number; readonly earlier: N };
  readonly thresholds?: {
    readonly hrMax?: number;
    readonly hrRest?: number;
    readonly lthr?: number;
    /** Threshold pace, `m:ss min/km`. */
    readonly thresholdPace?: string;
    /** Critical swim speed as a pace, `m:ss min/100 m`. */
    readonly css?: string;
    /** Values estimated by the server rather than set by the user. */
    readonly estimated?: readonly string[];
  };
}

/** The latest VO2max value at or before `at`, device readings and estimates alike. */
const vo2maxAt = (at: unknown) =>
  sql`(select value from (
         select r.value, r.measured_at as at from app.vo2max_readings r
         where r.deleted_at is null and r.measured_at <= ${at}
         union all
         select e.value, a.started_at as at from app.vo2max_estimates e join app.activities a on a.id = e.activity_id
         where a.deleted_at is null and a.started_at <= ${at}
       ) v order by at desc limit 1)`;

/**
 * The training load on `day` (`YYYY-MM-DD`, local) and VO2max at `at` (ISO 8601). Undefined if the user has none of
 * it yet.
 */
export async function trainingLoadContext(
  tx: Transaction,
  scope: { readonly day: string; readonly at: string },
): Promise<TrainingLoadContext | undefined> {
  const { rows: load } = await tx.execute<{ days_before: number; ctl: number; atl: number; tsb: number }>(
    sql`select d.days_before, t.ctl, t.atl, t.tsb
        from (values ${sql.join(
          LOAD_TREND_DAYS.map((d) => sql`(${d}::int)`),
          sql`, `,
        )}) as d(days_before)
        join app.daily_training_load t on t.user_id = app.current_user_id()
          and t.date = ${scope.day}::date - d.days_before
        where not exists (select from app.training_load_recompute where user_id = app.current_user_id())
          and not exists (select from app.training_load_rebuild where user_id = app.current_user_id())
        order by d.days_before`,
  );
  const at = sql`${scope.at}::timestamptz`;
  const { rows: vo2 } = await tx.execute<{ current: N; earlier: N }>(
    sql`select ${vo2maxAt(at)}::float8 as current,
               ${vo2maxAt(sql`${at} - make_interval(days => ${VO2MAX_TREND_DAYS})`)}::float8 as earlier`,
  );
  const t = await thresholdsOn(tx, scope.day);
  const thresholds = {
    ...(t.hrMax === undefined ? {} : { hrMax: round(t.hrMax, 0)! }),
    ...(t.hrRest === undefined ? {} : { hrRest: round(t.hrRest, 0)! }),
    ...(t.lthr === undefined ? {} : { lthr: round(t.lthr, 0)! }),
    ...(t.thresholdSpeedMps === undefined ? {} : { thresholdPace: formatPace(t.thresholdSpeedMps)! }),
    ...(t.cssMps === undefined ? {} : { css: formatPace(t.cssMps, true)! }),
    ...(t.estimated === undefined || t.estimated.length === 0
      ? {}
      : { estimated: t.estimated.map((key) => MODEL_THRESHOLD_KEYS[key] ?? key) }),
  };
  const current = vo2[0]?.current ?? null;
  const { model } = await loadSettings(tx);
  const today = load.find((row) => row.days_before === 0);
  const bands = formBands(model);
  const context: TrainingLoadContext = {
    ...(today === undefined
      ? {}
      : {
          scale: LOAD_SCALE_NAMES[model],
          startingForm: formState(today.tsb, bands),
          nextDayForm: formState(today.ctl - today.atl, bands),
          load: load.map((row) => ({
            daysBefore: row.days_before,
            ctl: round(row.ctl, 1)!,
            atl: round(row.atl, 1)!,
            tsb: round(row.tsb, 1)!,
          })),
        }),
    ...(current === null ? {} : { vo2max: { current: round(current, 1)!, earlier: round(vo2[0]?.earlier, 1) } }),
    ...(Object.keys(thresholds).length === 0 ? {} : { thresholds }),
  };
  return Object.keys(context).length === 0 ? undefined : context;
}
