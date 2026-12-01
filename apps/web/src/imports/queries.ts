import { queryOptions } from '@tanstack/react-query';
import { getImport, listImports } from './functions';

/** Poll interval while any file import is queued or being parsed. */
export const IMPORT_POLL_MS = 1_500;

/** Recent file imports of `userId`, newest first. Keyed by account so one account's imports never show for another. */
export const importsQuery = (userId: string) =>
  queryOptions({
    queryKey: ['activity-imports', userId],
    queryFn: () => listImports({ data: { userId } }),
  });

/** One file import by ID, so active polling is never displaced by newer imports in other sessions. */
export const importByIdQuery = (userId: string, importId: string) =>
  queryOptions({
    queryKey: ['activity-import', userId, importId],
    queryFn: () => getImport({ data: { userId, importId } }),
  });
