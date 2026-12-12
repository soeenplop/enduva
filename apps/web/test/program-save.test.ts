import { describe, expect, it } from 'vitest';
import {
  folderFailure,
  folderIdConflict,
  newSaveIdentity,
  programMutations,
  replaceFolderIdentity,
  retryIdentity,
  savable,
  savedAll,
} from '../src/strength/program-save';

const routine = (name: string, sortOrder: number) => ({
  folderId: null,
  name,
  notes: null,
  sortOrder,
  exercises: [],
});

describe('program save', () => {
  it('sends the same push on every attempt with one identity', () => {
    const identity = newSaveIdentity(2);
    const routines = [routine('Day 1', 0), routine('Day 2', 1)];
    const first = programMutations(identity, 'Basics', routines);
    expect(programMutations(identity, 'Basics', routines)).toEqual(first);
    expect(first.map((m) => [m.entity, m.entityId])).toEqual([
      ['routine_folder', identity.folder.id],
      ['routine', identity.routines[0]!.id],
      ['routine', identity.routines[1]!.id],
    ]);
    expect(first.slice(1).map((m) => (m.op === 'upsert' ? m.payload['folderId'] : undefined))).toEqual([
      identity.folder.id,
      identity.folder.id,
    ]);
    expect(new Set(first.map((m) => m.mutationId)).size).toBe(3);
    expect(newSaveIdentity(2).folder.id).not.toBe(identity.folder.id);
  });

  it('is saved only when every mutation took effect', () => {
    expect(savedAll([{ status: 'applied' }, { status: 'applied' }], 2)).toBe(true);
    expect(savedAll([{ status: 'applied' }, { status: 'rejected' }], 2)).toBe(false);
    expect(savedAll([{ status: 'applied' }], 2)).toBe(false);
  });

  it('checks the program against the API limits before it is sent', () => {
    expect(savable('Basics', [routine('Day 1', 0), routine('Day 2', 1)])).toBe(true);
    // Postgres can't store a NUL: day 2 would be rejected after the folder and day 1 commit.
    expect(savable('Basics', [routine('Day 1', 0), { ...routine('Day 2', 1), notes: 'heavy\0' }])).toBe(false);
    expect(savable(' ', [routine('Day 1', 0)])).toBe(false);
    expect(savable('Basics', [routine('x'.repeat(101), 0)])).toBe(false);
  });

  it('retries a rejected day under new ids and keeps what was saved', () => {
    const identity = newSaveIdentity(2);
    const routines = [routine('Day 1', 0), routine('Day 2', 1)];
    const next = retryIdentity(identity, [{ status: 'applied' }, { status: 'applied' }, { status: 'rejected' }]);
    expect(next.folder).toEqual(identity.folder);
    expect(next.routines[0]).toEqual(identity.routines[0]);
    expect(next.routines[1]!.id).not.toBe(identity.routines[1]!.id);
    expect(next.routines[1]!.mutationId).not.toBe(identity.routines[1]!.mutationId);
    // The retry replays the saved folder and day 1 (applied again, nothing twice) and tries day 2 afresh, in the
    // same folder.
    const retry = programMutations(next, 'Basics', routines);
    expect(retry.slice(0, 2)).toEqual(programMutations(identity, 'Basics', routines).slice(0, 2));
    expect(retry[2]!.op === 'upsert' ? retry[2]!.payload['folderId'] : undefined).toBe(identity.folder.id);
  });

  it('treats a folder id held by another account as a conflict and anything else as nothing saved', () => {
    expect(folderIdConflict({ status: 'conflict', reason: null })).toBe(true);
    // Account isolation hides the other row, so the push rejects it rather than reporting a conflict.
    expect(folderIdConflict({ status: 'rejected', reason: 'id_conflict' })).toBe(true);
    expect(folderIdConflict({ status: 'rejected', reason: 'constraint_violation' })).toBe(false);
    expect(folderFailure({ status: 'rejected', reason: 'id_conflict' })).toBe('folder_conflict');
    expect(folderFailure({ status: 'rejected', reason: 'constraint_violation' })).toBe('not_saved');
  });

  it('gives only the folder new ids when its create failed', () => {
    const identity = newSaveIdentity(2);
    const next = replaceFolderIdentity(identity);
    expect(next.routines).toEqual(identity.routines);
    expect(next.folder.id).not.toBe(identity.folder.id);
    expect(next.folder.mutationId).not.toBe(identity.folder.mutationId);
  });
});
