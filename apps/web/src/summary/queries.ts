import { queryOptions } from '@tanstack/react-query';
import { readHealth } from '../strength/queries';
import { getWeeklySummary } from './summary.functions';

/** The weekly summary of the week holding `week` (the last complete week without one), keyed by account. */
export const weeklySummaryQuery = (userId: string, week: string | undefined) =>
  queryOptions({
    queryKey: ['summary', userId, 'weekly', week ?? 'latest'],
    queryFn: () => readHealth(getWeeklySummary({ data: { userId, ...(week === undefined ? {} : { week }) } })),
  });
