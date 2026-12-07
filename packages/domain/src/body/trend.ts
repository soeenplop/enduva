// Body metric trend (task 3.3b): a time-weighted exponential moving average over daily values, so day-to-day noise
// (water, a late meal) flattens out and gaps between weigh-ins are handled. With one value a day, each day moves the
// trend 10 % of the way to that day's value (the classic weight-trend smoothing); after a gap of `n` days, the value
// weighs as much as `n` daily steps would: 1 − 0.9ⁿ.

/** Time constant in days: with daily values, the smoothing factor is 1 − e^(−1/τ) = 0.1. */
export const BODY_TREND_TIME_CONSTANT_DAYS = -1 / Math.log(0.9);

export interface DailyValue {
  /** Local day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly value: number;
}

export interface TrendPoint extends DailyValue {
  /** The smoothed value on this day. */
  readonly trend: number;
}

const DAY_MS = 86_400_000;

/**
 * The smoothed series of `days` (one value per day, oldest first). The trend starts at the first value; each later
 * day moves it towards its value by 1 − e^(−Δ/τ), Δ the days since the previous value.
 */
export function smoothBodyTrend(
  days: readonly DailyValue[],
  timeConstantDays: number = BODY_TREND_TIME_CONSTANT_DAYS,
): TrendPoint[] {
  const points: TrendPoint[] = [];
  let previous: TrendPoint | undefined;
  for (const day of days) {
    let trend = day.value;
    if (previous !== undefined) {
      const gap = (Date.parse(day.date) - Date.parse(previous.date)) / DAY_MS;
      if (!(gap > 0)) throw new RangeError(`Days must be ascending and unique: ${previous.date}, ${day.date}`);
      trend = previous.trend + (1 - Math.exp(-gap / timeConstantDays)) * (day.value - previous.trend);
    }
    previous = { date: day.date, value: day.value, trend };
    points.push(previous);
  }
  return points;
}
