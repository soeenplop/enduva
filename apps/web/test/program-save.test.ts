import { describe, expect, it } from 'vitest';
import { newSaveIdentity, programMutations, savedAll } from '../src/strength/program-save';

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
});
