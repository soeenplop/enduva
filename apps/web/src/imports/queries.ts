import type { ActivityImport } from '@enduva/api-client';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import { consentsQuery } from '../consent/queries';
import { getImport, type ImportList, listImports } from './functions';
import { upsertImport } from './upload';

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

/**
 * Synchronizes related caches when an import reaches a terminal status (`done` or `failed`):
 * updates and invalidates recent imports, invalidates `['activities', userId]` on completion so cached
 * Endurance lists refetch immediately, and refreshes consents on `consent_required`.
 */
export function syncTerminalImportCaches(queryClient: QueryClient, userId: string, item: ActivityImport): void {
  if (item.status !== 'done' && item.status !== 'failed') return;
  const importsKey = importsQuery(userId).queryKey;
  queryClient.setQueryData<ImportList>(importsKey, (current) =>
    Array.isArray(current) ? upsertImport(current, item) : [item],
  );
  void queryClient.invalidateQueries({ queryKey: importsKey });
  if (item.status === 'done') {
    void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
  } else if (item.error === 'consent_required') {
    void queryClient.invalidateQueries({ queryKey: consentsQuery(userId).queryKey });
  }
}
