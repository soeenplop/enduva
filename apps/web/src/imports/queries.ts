import { queryOptions } from '@tanstack/react-query';
import { listImports } from './functions';

/** Poll interval while any file import is queued or being parsed. */
export const IMPORT_POLL_MS = 1_500;

/** Recent file imports of `userId`, newest first. Keyed by account so one account's imports never show for another. */
export const importsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['activity-imports', userId],
    queryFn: () => listImports({ data: { userId } }),
  });
