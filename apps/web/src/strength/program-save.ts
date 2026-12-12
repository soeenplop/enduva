import { RoutineData, RoutineFolderData, type SyncMutation, type SyncMutationResult } from '@enduva/contracts';

// Saving a generated program (task 2.11) through sync pushes with ids the browser chose
// when the program arrived. The push runs in one transaction and logs each mutation id, so sending the same save
// again (after an error, or a timeout that may have hidden a commit) applies nothing twice. The push commits what it
// applies even when it rejects another mutation, and replays a logged rejection; so the program is checked against the
// API's limits first, and a mutation that was rejected anyway gets new ids, so the next save tries it again.

export interface SaveIdentity {
  readonly folder: { readonly id: string; readonly mutationId: string };
  readonly routines: { readonly id: string; readonly mutationId: string }[];
}

const pair = () => ({ id: crypto.randomUUID(), mutationId: crypto.randomUUID() });

/** A new identity for a program of `count` routines; keep it for every save attempt of that program. */
export const newSaveIdentity = (count: number): SaveIdentity => ({
  folder: pair(),
  routines: Array.from({ length: count }, pair),
});

/** The mutations for the folder named `folderName` and its routines, in order. */
export function programMutations(
  identity: SaveIdentity,
  folderName: string,
  routines: readonly RoutineData[],
): [SyncMutation, ...SyncMutation[]] {
  if (identity.routines.length !== routines.length) throw new Error('one id per routine');
  return [
    {
      mutationId: identity.folder.mutationId,
      entity: 'routine_folder',
      entityId: identity.folder.id,
      op: 'upsert',
      payload: { name: folderName, sortOrder: 0 },
    },
    ...routines.map((routine, i) => ({
      mutationId: identity.routines[i]!.mutationId,
      entity: 'routine',
      entityId: identity.routines[i]!.id,
      op: 'upsert' as const,
      payload: { ...routine, folderId: identity.folder.id },
    })),
  ];
}

/** Whether the folder create collided with another row, including a row hidden by account isolation. */
export const folderIdConflict = (result: Pick<SyncMutationResult, 'status' | 'reason'>) =>
  result.status === 'conflict' || (result.status === 'rejected' && result.reason === 'id_conflict');

/**
 * Why the folder create didn't take effect: an id conflict, which the save retries at once under new folder ids, or
 * anything else. Either way no routine was sent yet, so nothing of the program is saved.
 */
export const folderFailure = (result: Pick<SyncMutationResult, 'status' | 'reason'>) =>
  folderIdConflict(result) ? ('folder_conflict' as const) : ('not_saved' as const);

/** Only the folder needs new ids when its create failed before any routines were sent. */
export const replaceFolderIdentity = (identity: SaveIdentity): SaveIdentity => ({ ...identity, folder: pair() });

/** Whether every mutation of the save took effect, now or in an earlier attempt. */
export const savedAll = (results: readonly Pick<SyncMutationResult, 'status'>[], count: number) =>
  results.length === count && results.every((result) => result.status === 'applied');

/** Whether any string in `value` holds a NUL, which Postgres text can't store. */
const hasNul = (value: unknown): boolean =>
  typeof value === 'string'
    ? value.includes('\0')
    : typeof value === 'object' && value !== null && Object.values(value).some(hasNul);

/** Whether the API would accept the program's folder and routines, so a save can't stop halfway on its content. */
export const savable = (folderName: string, routines: readonly RoutineData[]) =>
  RoutineFolderData.safeParse({ name: folderName, sortOrder: 0 }).success &&
  routines.every((routine) => RoutineData.safeParse(routine).success) &&
  !hasNul([folderName, routines]);

/** The identity for the next attempt: what took effect keeps its ids, anything else gets new ones. */
export function retryIdentity(
  identity: SaveIdentity,
  results: readonly Pick<SyncMutationResult, 'status'>[],
): SaveIdentity {
  const keep = (old: SaveIdentity['folder'], i: number) => (results[i]?.status === 'applied' ? old : pair());
  return { folder: keep(identity.folder, 0), routines: identity.routines.map((old, i) => keep(old, i + 1)) };
}
