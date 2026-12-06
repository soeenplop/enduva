import type { RoutineData, SyncMutation, SyncMutationResult } from '@enduva/contracts';

// Saving a generated program (task 2.11) in one sync push: the folder and its routines with ids the browser chose
// when the program arrived. The push runs in one transaction and logs each mutation id, so sending the same save
// again (after an error, or a timeout that may have hidden a commit) applies nothing twice.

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

/** The push that creates the folder named `folderName` with `routines` in it, in order. */
export function programMutations(
  identity: SaveIdentity,
  folderName: string,
  routines: readonly RoutineData[],
): SyncMutation[] {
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

/** Whether every mutation of the save took effect, now or in an earlier attempt. */
export const savedAll = (results: readonly Pick<SyncMutationResult, 'status'>[], count: number) =>
  results.length === count && results.every((result) => result.status === 'applied');
