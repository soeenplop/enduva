// The worker's Storage sweeps: they list a bucket and remove objects that no row of this database names (stream
// revisions, import originals, meal photos, export ZIPs). During the cutover to the one database (docs/runbooks/cutover.md) the
// buckets still hold the old stack's objects, which the new, empty database doesn't name, and a rollback needs them.
// So while the cutover guard `AUTH_USERS_CREATED_AFTER` is set, the sweeps are paused (the export one through
// `runExports`' `pauseOrphanSweep`); deletions that a row asks for (a purge, an account deletion, an export's expiry)
// still run.

export interface StorageSweep {
  /** Logged with the counts when the sweep removed something. */
  readonly done: string;
  /** Logged when the sweep failed; it runs again next time. */
  readonly failed: string;
  /** Runs the sweep; resolves to what it removed. */
  readonly run: () => Promise<Readonly<Record<string, number>>>;
}

export interface SweepHooks {
  readonly onDone: (counts: Readonly<Record<string, number>>, message: string) => void;
  readonly onError: (error: unknown, message: string) => void;
}

/** Runs each sweep in turn unless paused; a failing sweep doesn't stop the next. */
export async function runStorageSweeps(
  sweeps: readonly StorageSweep[],
  { paused, onDone, onError }: SweepHooks & { readonly paused: boolean },
): Promise<void> {
  if (paused) return;
  for (const sweep of sweeps) {
    try {
      const counts = await sweep.run();
      if (Object.values(counts).some((count) => count > 0)) onDone(counts, sweep.done);
    } catch (error) {
      onError(error, sweep.failed);
    }
  }
}
