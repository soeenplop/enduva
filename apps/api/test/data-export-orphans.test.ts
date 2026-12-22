import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { runExports } from '../src/data-export/build.js';
import { EXPORT_BUCKET } from '../src/data-export/inventory.js';
import type { Storage } from '../src/storage/storage.js';

// No export rows anywhere: every scan and every row check finds nothing.
vi.mock('@enduva/db', () => {
  const tx = { execute: async () => ({ rows: [] }) };
  return {
    withWorkerScanTx: async (_db: unknown, fn: (t: typeof tx) => unknown) => fn(tx),
    withWorkerTx: async (_db: unknown, _user: string, fn: (t: typeof tx) => unknown) => fn(tx),
  };
});

const USER = '00000000-0000-4000-8000-000000000001';
const EXPORT = '00000000-0000-4000-8000-000000000002';

/** The exports bucket holds one ZIP, two hours old, that no row of this database names. */
function bucket() {
  const listAll = vi.fn(async () => [
    { path: `${USER}/${EXPORT}.zip`, updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
  ]);
  const remove = vi.fn(async () => undefined);
  return { storage: { listAll, remove } as unknown as Storage, listAll, remove };
}

describe('runExports orphan sweep', () => {
  const db = {} as Database;

  it('leaves the exports bucket alone while the cutover guard pauses it', async () => {
    const { storage, listAll, remove } = bucket();
    const onError = vi.fn();
    expect(await runExports({ db, storage }, onError, { pauseOrphanSweep: true })).toEqual({ built: 0, expired: 0 });
    expect(listAll).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('removes a ZIP no ready export names otherwise', async () => {
    const { storage, remove } = bucket();
    const onError = vi.fn();
    await runExports({ db, storage }, onError);
    expect(remove).toHaveBeenCalledExactlyOnceWith(EXPORT_BUCKET, [`${USER}/${EXPORT}.zip`]);
    expect(onError).not.toHaveBeenCalled();
  });
});
