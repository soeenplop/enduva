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
