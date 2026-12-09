import { queryOptions } from '@tanstack/react-query';
import { overallListPollInterval, overallVersionPollInterval } from './overall';
import { getOverallAnalysisList, getOverallAnalysisVersion } from './overall.functions';

/** The overall analysis's versions, keyed by account and polled while one is being written (#520). */
export const overallAnalysisListQuery = (userId: string) =>
  queryOptions({
    queryKey: ['ai', userId, 'overall', 'list'],
    queryFn: () => getOverallAnalysisList({ data: { userId } }),
    refetchInterval: (query) => overallListPollInterval(query.state.data),
  });

/** One version with its output, polled while it is being written. */
export const overallAnalysisQuery = (userId: string, id: string) =>
  queryOptions({
    queryKey: ['ai', userId, 'overall', 'version', id],
    queryFn: () => getOverallAnalysisVersion({ data: { userId, id } }),
    refetchInterval: (query) => overallVersionPollInterval(query.state.data),
  });
