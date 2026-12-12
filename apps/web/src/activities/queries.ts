import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { analysisPollInterval } from './analysis';
import { getActivityAnalysisState } from './analysis.functions';
import { getActivityDetail, getMapConfig } from './detail.functions';
import { read } from '../strength/queries';
import { getActivityIndexPage, getActivityPage, getActivityRange, getPersonalRecords } from './functions';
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

/** The index (ids, start times, share links) page by page: what the page lists without the health-data consent. */
export const activityIndexQuery = (userId: string) =>
  infiniteQueryOptions({
    queryKey: ['activities', userId, 'index'],
    queryFn: ({ pageParam }) =>
      read(getActivityIndexPage({ data: { userId, ...(pageParam !== undefined && { offset: pageParam }) } })),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) =>
      typeof last === 'object' && last !== null ? (last.nextOffset ?? undefined) : undefined,
  });

/** Personal records across the user's activities, keyed by account. */
export const personalRecordsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['activities', userId, 'records'],
    queryFn: () => getPersonalRecords({ data: { userId } }),
  });

/** One activity's full detail and ETag, keyed by account and activity ID. */
export const activityDetailQuery = (userId: string, activityId: string) =>
  queryOptions({
    queryKey: ['activities', userId, 'detail', activityId],
    queryFn: () => getActivityDetail({ data: { userId, activityId } }),
  });

/** Read once per page load: the tile proxy URL only changes with a deploy. */
export const mapConfigQuery = queryOptions({
  queryKey: ['map-config'],
  queryFn: () => getMapConfig(),
  staleTime: Number.POSITIVE_INFINITY,
});

/** The activity's AI analysis, polled while it is being written (task 1.9). */
export const activityAnalysisQuery = (userId: string, activityId: string) =>
  queryOptions({
    queryKey: ['activities', userId, 'analysis', activityId],
    queryFn: () => getActivityAnalysisState({ data: { userId, activityId } }),
    refetchInterval: (query) => analysisPollInterval(query.state.data),
  });
