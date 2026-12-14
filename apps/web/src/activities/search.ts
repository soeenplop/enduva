import type { ActivitySport } from './model';
import { addDays, type Day, isDay, isMonth, type Month, startOfDay } from './time';

/** The sports the API knows, in the order the filter shows them. */
export const sports: readonly ActivitySport[] = ['run', 'ride', 'hike', 'swim_pool', 'swim_open_water', 'other'];

/** `/endurance`'s URL state: the view, the filters and the calendar's month. Invalid values are dropped. */
export interface EnduranceSearch {
  readonly view?: 'calendar' | undefined;
  readonly sport?: ActivitySport | undefined;
  /** First and last day of the list's date range, inclusive, in the user's time zone. */
  readonly from?: Day | undefined;
  readonly to?: Day | undefined;
  readonly month?: Month | undefined;
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function validateSearch(search: Record<string, unknown>): EnduranceSearch {
  const sport = sports.find((s) => s === search['sport']);
  const from = text(search['from']);
  const to = text(search['to']);
  const month = text(search['month']);
  return {
    ...(search['view'] === 'calendar' && { view: 'calendar' as const }),
    ...(sport && { sport }),
    ...(isDay(from) && { from }),
    ...(isDay(to) && { to }),
    ...(isMonth(month) && { month }),
  };
}

/** The list's API filters: the date range as instants, its last day included. */
export const listFilters = ({ sport, from, to }: EnduranceSearch, timeZone: string) => ({
  sport,
  from: from === undefined ? undefined : startOfDay(from, timeZone).toISOString(),
  to: to === undefined ? undefined : startOfDay(addDays(to, 1), timeZone).toISOString(),
});
