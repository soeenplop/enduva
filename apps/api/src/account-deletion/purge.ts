// Account deletion, worker side (task 0.13b). `DELETE /v1/me` records the deletion in app.account_deletions and
// revokes the user's devices; from that commit on the session check refuses the account. The worker then purges it
// here. Every step is idempotent, so a crash or a failed step is simply retried on the next run, and two workers
// purging the same account at once do no harm.
import { type Database, type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { StoredAppleToken } from '../apple/revoke.js';

export interface PurgeDeps {
  readonly db: Database;
  /** Hard-deletes the Supabase Auth user; resolves when it is gone (also if it was already). */
  readonly deleteAuthUser: (userId: string) => Promise<void>;
  /** Deletes the user's Storage objects in every bucket (`deleteUserObjects`, src/storage), exports included. */
  readonly deleteObjects: (userId: string) => Promise<void>;
  /** Revokes one Sign in with Apple token with its client ID (`appleTokenRevoker`, src/apple). */
  readonly revokeAppleToken: (userId: string, token: StoredAppleToken) => Promise<void>;
}

/**
 * Purges one account whose deletion was requested:
 *
 * 0. Revokes every stored Sign in with Apple token with its own client ID (task 0.14), before step 2 deletes the
 *    tokens. Revoking twice does no harm, so a purge that fails later simply revokes again on its retry.
 * 1. Clears every job of the user on every queue (user jobs carry the user in `data.userId`), whatever its state,
 *    down to `{userId}` with no output, then deletes those that aren't running: queued ones never run, finished ones
 *    are gone. A running job can't be deleted under its worker; its row stays, still findable by `data.userId`, and
 *    it checks `isAccountActive` before it writes (see `withActiveUser`).
 * 2. Deletes the user's rows: deleting the profile cascades to every account table. Same transaction as 1.
 * 3. Deletes the user's Storage objects.
 * 4. Hard-deletes the Auth user (and with it every Auth session and refresh token). Last, because its cascade also
 *    removes a profile that a first request inserted just before the deletion was requested (ADR-0002).
 * 5. Marks the deletion complete, but only once no job of the user is left. Otherwise it stays pending and the next
 *    run repeats the purge: a job that was running has finished, failed or been retried by then (with whatever
 *    payload or output pg-boss wrote meanwhile) and is cleared and deleted then.
 *
 * Resolves to whether the deletion is complete.
 */
export async function purgeAccount(deps: PurgeDeps, userId: string): Promise<boolean> {
  // The profile lock waits for a token capture in flight (POST /v1/me/apple/tokens takes it too), so its token is
  // read here and revoked; a capture after this point finds the deletion and stores nothing.
  const { rows: appleTokens } = await withWorkerTx(deps.db, userId, async (tx) => {
    await tx.execute(sql`select from app.profiles where user_id = app.current_user_id() for update`);
    return tx.execute<{ clientId: string; ciphertext: string }>(
      sql`select client_id as "clientId", refresh_token_ciphertext as ciphertext from app.apple_tokens
          where user_id = app.current_user_id() order by client_id`,
    );
  });
  for (const token of appleTokens) await deps.revokeAppleToken(userId, token);
  await withWorkerTx(deps.db, userId, async (tx) => {
    const { rows: jobs } = await tx.execute<{ name: string; id: string }>(
      sql`update pgboss.job set data = jsonb_build_object('userId', ${userId}::text), output = null
          where data ->> 'userId' = ${userId} returning name, id`,
    );
    if (jobs.length > 0) {
      const keys = sql.join(
        jobs.map((job) => sql`(${job.name}, ${job.id}::uuid)`),
        sql`, `,
      );
      await tx.execute(sql`delete from pgboss.job where state <> 'active' and (name, id) in (${keys})`);
    }
    await tx.execute(sql`delete from app.profiles where user_id = app.current_user_id()`);
  });
  await deps.deleteObjects(userId);
  await deps.deleteAuthUser(userId);
  const { rows } = await withWorkerTx(deps.db, userId, (tx) =>
    tx.execute<{ completed: boolean }>(
      sql`update app.account_deletions set completed_at = now()
          where user_id = app.current_user_id() and completed_at is null
            and not exists (select from pgboss.job where data ->> 'userId' = ${userId})
          returning true as completed`,
    ),
  );
  return rows.length > 0;
}

/** The oldest pending deletions, at most `limit`, leaving out the users in `skip`. */
export async function pendingDeletions(db: Database, limit = 20, skip: readonly string[] = []): Promise<string[]> {
  const { rows } = await withWorkerScanTx(db, (tx) =>
    tx.execute<{ user_id: string }>(
      sql`select user_id from app.account_deletions
          where completed_at is null and not (user_id = any(${`{${skip.join(',')}}`}::uuid[]))
          order by requested_at limit ${limit}`,
    ),
  );
  return rows.map((row) => row.user_id);
}

/**
 * When a failed purge may run again: after 1 minute, doubling per failure up to an hour. In memory, so a worker
 * restart retries at once. A failing purge (e.g. Apple down for its revocation) therefore leaves the batch to the
 * deletions behind it instead of taking the same slots on every run.
 */
export class RetryBackoff {
  private readonly failures = new Map<string, { count: number; until: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly baseMs = 60_000,
    private readonly maxMs = 3_600_000,
  ) {}

  /** Users whose next attempt isn't due yet. */
  waiting(): string[] {
    const now = this.now();
    return [...this.failures].filter(([, entry]) => entry.until > now).map(([userId]) => userId);
  }

  failed(userId: string): void {
    const count = (this.failures.get(userId)?.count ?? 0) + 1;
    this.failures.set(userId, { count, until: this.now() + Math.min(this.baseMs * 2 ** (count - 1), this.maxMs) });
  }

  succeeded(userId: string): void {
    this.failures.delete(userId);
  }
}

export interface RunOptions {
  /** Shared across runs by the worker; a fresh one (no backoff) by default. */
  readonly backoff?: RetryBackoff;
  readonly limit?: number;
}

/**
 * Runs the pending deletions once, each on its own: a failed purge stays pending, is backed off (`RetryBackoff`) and
 * retried later; the others go on. Returns the users whose purge failed and those whose purge waits for a running
 * job (pending too).
 */
export async function runPendingDeletions(
  deps: PurgeDeps,
  onError: (userId: string, error: unknown) => void,
  { backoff = new RetryBackoff(), limit }: RunOptions = {},
): Promise<{ failed: string[]; waiting: string[] }> {
  const failed: string[] = [];
  const waiting: string[] = [];
  for (const userId of await pendingDeletions(deps.db, limit, backoff.waiting())) {
    try {
      if (!(await purgeAccount(deps, userId))) waiting.push(userId);
      backoff.succeeded(userId);
    } catch (error) {
      failed.push(userId);
      backoff.failed(userId);
      onError(userId, error);
    }
  }
  return { failed, waiting };
}

/**
 * Serializes the transaction user's account status with deletion: the AI egress gate takes it `shared` before it reads
 * the status (and holds it through the provider call), and both deletion-marker writers (`DELETE /v1/me`,
 * `ensureDeletionMarker`) take it `exclusive` before they insert the marker. So a deletion either commits before the
 * gate reads the status, and the gate sees it, or waits until the call has ended. A transaction-scoped advisory lock
 * on the user ID, released at commit or rollback. Lock order: this lock first, then any consent row; the writers lock
 * no consent row, so no cycle is possible.
 */
export async function lockAccountStatus(tx: Transaction, mode: 'shared' | 'exclusive'): Promise<void> {
  const key = sql`pg_catalog.hashtextextended('app.account:' || app.current_user_id()::text, 0)`;
  await tx.execute(
    mode === 'shared'
      ? sql`select pg_catalog.pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_catalog.pg_advisory_xact_lock(${key})`,
  );
}

/** The user still has a profile and hasn't asked for deletion. For worker transactions acting for that user. */
export async function isAccountActive(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute<{ active: boolean }>(
    sql`select exists (select from app.profiles where user_id = app.current_user_id())
               and not exists (select from app.account_deletions where user_id = app.current_user_id()) as active`,
  );
  return rows[0]?.active === true;
}

/**
 * How every user job runs its work (02-architecture → Authentication: the account is checked before each queued job
 * runs): in a worker transaction for the user, only while the account is active. Resolves to `undefined` without
 * running `fn` if it isn't; the job then just ends.
 */
export function withActiveUser<T>(
  db: Database,
  userId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T | undefined> {
  return withWorkerTx(db, userId, async (tx) => ((await isAccountActive(tx)) ? fn(tx) : undefined));
}
