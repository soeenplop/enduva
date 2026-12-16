import { queryOptions } from '@tanstack/react-query';
import { read } from '../strength/queries';
import { getPlanWeek } from './plan.functions';
import { addDays } from './week';

/** The week of planned sessions starting on `monday`, keyed by account. */
export const planWeekQuery = (userId: string, monday: string) =>
  queryOptions({
    queryKey: ['plan', userId, 'week', monday],
    queryFn: () => read(getPlanWeek({ data: { userId, from: monday, to: addDays(monday, 6) } })),
  });

/**
 * The planned sessions of `day` alone, keyed by account. For the daily overview: it shows only today's sessions, so it
 * needs no week and so no week start (#680).
 */
export const planDayQuery = (userId: string, day: string) =>
  queryOptions({
    queryKey: ['plan', userId, 'day', day],
    queryFn: () => read(getPlanWeek({ data: { userId, from: day, to: day } })),
  });
