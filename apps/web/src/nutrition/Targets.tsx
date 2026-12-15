import type { DailyNutritionTarget, MeasuredActiveEnergy, NutritionTargetInput } from '@enduva/api-client';
import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';

/** What the targets still need, each with a link to where it is given. */
export function MissingInputs({ missing }: Readonly<{ missing: readonly NutritionTargetInput[] }>) {
  if (missing.length === 0) return null;
  const link = 'font-semibold text-primary underline';
  return (
    <div role="status" className="rounded-md border border-border bg-surface-muted p-3 text-small">
      <p>{m.targets_missing()}</p>
      <ul className="mt-1 flex flex-col gap-1">
        {missing.map((input) => (
          <li key={input} data-missing={input}>
            {input === 'goal' ? (
              <Link to="/nutrition/goal" className={link}>
                {m.targets_missing_goal()}
              </Link>
            ) : input === 'weight' ? (
              <Link to="/nutrition/weight" className={link}>
                {m.targets_missing_weight()}
              </Link>
            ) : (
              <Link to="/profile" hash="details-title" className={link}>
                {input === 'birth_date' ? m.targets_missing_birth_date() : m.targets_missing_height()}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A signed whole number in the page's language: "+200", "−300". */
export const signed = (value: number) =>
  new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0, signDisplay: 'exceptZero' }).format(value);

/** How much the active medication period changed the day's target (#488); nothing without a change. */
export function MedicationAdjustment({ kcal }: Readonly<{ kcal: number }>) {
  if (kcal === 0) return null;
  return (
    <p className="text-small text-muted" data-target="medication">
      {m.targets_medication({ kcal: signed(kcal) })}
    </p>
  );
}

/**
 * The line about the measured active energy behind a `measure` target (#496): the target's day (`isToday` names it
 * today), the window average and the share counted. A day without data yet is said so, not shown as 0 kcal.
 */
export function measuredActivityText(active: MeasuredActiveEnergy, isToday: boolean): string {
  const whole = (value: number) => new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0 }).format(value);
  const values = {
    today: whole(active.todayKcal ?? 0),
    average: whole(active.averageKcal ?? 0),
    days: active.windowDays,
    percent: Math.round(active.share * 100),
    credited: whole(active.creditedKcal),
  };
  if (active.averageKcal === null) return m.targets_active_none();
  if (active.todayKcal === null) return m.targets_active_window_no_day(values);
  if (active.windowDays === 1) return isToday ? m.targets_active_today(values) : m.targets_active_day(values);
  return isToday ? m.targets_active_window(values) : m.targets_active_window_day(values);
}

export function MeasuredActivity({ active, isToday }: Readonly<{ active: MeasuredActiveEnergy; isToday: boolean }>) {
  return (
    <p className="text-small text-muted" data-target="active-energy">
      {measuredActivityText(active, isToday)}
    </p>
  );
}

/** One line of the target's breakdown: a value, a change (shown signed) or a sum. */
export interface BreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly detail?: string;
  readonly kcal: number;
  readonly kind: 'value' | 'change' | 'sum';
}

const ACTIVITY_LEVEL_LABEL = {
  sedentary: m.goal_activity_sedentary,
  light: m.goal_activity_light,
  moderate: m.goal_activity_moderate,
  active: m.goal_activity_active,
  very_active: m.goal_activity_very_active,
} as const;

/**
 * How the day's kcal target is computed (#654), from the API's breakdown so web and iPhone show the same numbers:
 * BMR (or resting energy), activity, daily expenditure, weight goal, the floor and medication when they changed it,
 * and the target. The changes add up to the sums. `share` is the measured active energy's credit share, if any.
 */
export function breakdownRows(target: DailyNutritionTarget, share?: number): BreakdownRow[] {
  const { bmr, activity, goal, floor } = target.breakdown;
  const number = (value: number, digits = 1) =>
    new Intl.NumberFormat(getLocale(), { maximumFractionDigits: digits }).format(value);
  const sex =
    bmr.sex === null
      ? m.breakdown_sex_unknown()
      : bmr.sex === 'male'
        ? m.breakdown_sex_male()
        : m.breakdown_sex_female();
  const rows: BreakdownRow[] = [
    {
      key: 'bmr',
      label: m.breakdown_bmr(),
      detail:
        bmr.formula === 'katch_mcardle'
          ? m.breakdown_bmr_katch({ weight: number(bmr.weightKg), fat: number(bmr.bodyFatPercent ?? 0) })
          : m.breakdown_bmr_mifflin({
              weight: number(bmr.weightKg),
              height: number(bmr.heightCm),
              age: bmr.ageYears,
              sex,
            }),
      kcal: target.bmrKcal,
      kind: 'value',
    },
  ];
  if (activity.basis === 'resting')
    rows.push({
      key: 'resting',
      label: m.breakdown_resting(),
      detail: m.breakdown_resting_detail(),
      kcal: activity.basisKcal,
      kind: 'value',
    });
  const factor = activity.factor === null ? '' : number(activity.factor, 3);
  rows.push(
    {
      key: 'activity',
      label: m.breakdown_activity(),
      detail:
        activity.factor === null
          ? m.breakdown_activity_measured({ percent: Math.round((share ?? 0) * 100) })
          : activity.level === null
            ? m.breakdown_activity_fallback({ factor })
            : m.breakdown_activity_level({ level: ACTIVITY_LEVEL_LABEL[activity.level](), factor }),
      kcal: activity.addedKcal,
      kind: 'change',
    },
    { key: 'tdee', label: m.breakdown_tdee(), kcal: target.tdeeKcal, kind: 'sum' },
    {
      key: 'goal',
      label: m.breakdown_goal(),
      detail:
        goal.goal === 'maintain'
          ? m.breakdown_goal_maintain()
          : (goal.goal === 'lose' ? m.breakdown_goal_lose : m.breakdown_goal_gain)({
              pace: number(goal.paceKgPerWeek, 2),
            }),
      kcal: goal.kcal,
      kind: 'change',
    },
  );
  if (floor.addedKcal !== 0)
    rows.push({
      key: 'floor',
      label: m.breakdown_floor(),
      detail: m.breakdown_floor_detail({ floor: m.diary_kcal({ kcal: number(floor.kcal, 0) }) }),
      kcal: floor.addedKcal,
      kind: 'change',
    });
  if (target.medicationKcal !== 0)
    rows.push({ key: 'medication', label: m.breakdown_medication(), kcal: target.medicationKcal, kind: 'change' });
  rows.push({ key: 'total', label: m.breakdown_total(), kcal: target.totalKcal, kind: 'sum' });
  return rows;
}

/** The target's breakdown, collapsed behind "How is this target calculated?". */
export function TargetBreakdown({
  target,
  share,
}: Readonly<{ target: DailyNutritionTarget; share: number | undefined }>) {
  const whole = (value: number, sign: boolean) =>
    m.diary_kcal({
      kcal: new Intl.NumberFormat(getLocale(), {
        maximumFractionDigits: 0,
        signDisplay: sign ? 'exceptZero' : 'auto',
      }).format(value),
    });
  return (
    <details className="text-small" data-target="breakdown">
      <summary className="cursor-pointer font-semibold text-primary">{m.breakdown_summary()}</summary>
      <dl className="mt-2 flex flex-col gap-2">
        {breakdownRows(target, share).map((row) => (
          <div
            key={row.key}
            data-breakdown={row.key}
            className={`flex items-start justify-between gap-3 ${row.kind === 'sum' ? 'border-t border-border pt-2 font-semibold' : ''}`}
          >
            <dt className="flex flex-col">
              <span>{row.label}</span>
              {row.detail !== undefined && <span className="text-muted">{row.detail}</span>}
            </dt>
            <dd className="shrink-0 tabular-nums">{whole(row.kcal, row.kind === 'change')}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-muted">{m.breakdown_note()}</p>
    </details>
  );
}
