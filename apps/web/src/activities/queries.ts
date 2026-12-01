import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { getActivityPage, getActivityRange } from './functions';
import type { ActivitySport } from './model';

export interface ActivityFilters {
  readonly sport?: ActivitySport | undefined;
  /** Instants (ISO 8601): started at or after `from`, before `to`. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

const defined = (filters: ActivityFilters) =>
  Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined)) as ActivityFilters;

/** The list, page by page. Keyed by account like the consents, so one account's pages never show for another. */
export const activityPagesQuery = (userId: string, filters: ActivityFilters) =>
  infiniteQueryOptions({
    queryKey: ['activities', userId, 'pages', defined(filters)],
    queryFn: ({ pageParam }) =>
      getActivityPage({ data: { userId, ...defined(filters), ...(pageParam && { cursor: pageParam }) } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last !== null && last !== 'account_changed' ? (last.nextCursor ?? undefined) : undefined,
  });

/** Every activity in [`from`, `to`), for the calendar and the totals. */
export const activityRangeQuery = (
  userId: string,
  range: { sport?: ActivitySport | undefined; from: string; to: string },
) =>
  queryOptions({
    queryKey: ['activities', userId, 'range', defined(range)],
    queryFn: () =>
      getActivityRange({ data: { userId, ...defined({ sport: range.sport }), from: range.from, to: range.to } }),
  });
