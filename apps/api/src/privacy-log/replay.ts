// Privacy-log replay (task G1.3, ADR-0007): applies the ENTIRE privacy event log to a restored system (Supabase
// database + Storage) before any API or worker serves it. Not only the events after the backup: a deletion marker
// can predate the backup while its purge landed after it. Every step is idempotent, so replaying twice changes
// nothing, and a replay that fails anywhere (crash, Storage or Auth down) completes when it is run again.
import type { ConsentPurpose } from '@enduva/contracts';
import { type Database, type Transaction, withUserTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { purgeAccount, type PurgeDeps } from '../account-deletion/purge.js';
import { ensureDeletionMarker } from '../account-deletion/reconcile.js';
import { bindPrivacyLog } from './binding.js';
import { setConsent } from '../consent/consent.js';
import type { LoggedEvent, PrivacyLog } from './log.js';

export interface ReplayDeps {
  /** As the API login: sets consents (and creates a missing profile), under RLS like a request of that user. */
  readonly api: Database;
  /** The account purge (src/account-deletion), as the worker login. */
  readonly purge: PurgeDeps;
  /**
   * Deletes the user's health data recorded up to `before` (issue #212, not built yet). Replay refuses a log with
   * purge events while it is missing.
   */
  readonly purgeHealthData?: (userId: string, before: Date) => Promise<void>;
  /**
   * No worker runs (the restore procedure): a restored `active` job is stale, not running, and is deleted with the
   * user's other jobs instead of keeping the deletion pending until a worker finishes it.
   */
  readonly workersStopped?: boolean;
}

export interface ReplaySummary {
  /** Deleted accounts purged again. */
  readonly accounts: number;
  /** Of those, the ones still pending: a restored `active` job of the user is left (the worker completes them). */
  readonly pending: number;
  /** Users × purposes whose latest consent was applied. */
  readonly consents: number;
  /** Users whose health-data purge was re-run. */
  readonly purges: number;
}

type ConsentEvent = Extract<LoggedEvent, { type: 'consent_change' }>;

/** A purpose's latest event, and since when that state holds (see `fold`). */
interface ConsentState {
  readonly event: ConsentEvent;
  readonly since: Date;
}

/** What the log says, folded per user: the outcome doesn't depend on the order users are replayed in. */
interface Folded {
  readonly deleted: Set<string>;
  /** The latest consent event per user and purpose. */
  readonly consents: Map<string, Map<ConsentPurpose, ConsentState>>;
  /** The latest purge per user: purging everything up to it covers every earlier purge. */
  readonly purges: Map<string, Date>;
}

async function fold(log: PrivacyLog): Promise<Folded> {
  const folded: Folded = { deleted: new Set(), consents: new Map(), purges: new Map() };
  for await (const event of log.events()) {
    if (event.type === 'account_deletion') folded.deleted.add(event.userId);
    else if (event.type === 'consent_change') {
      const purposes = folded.consents.get(event.userId) ?? new Map<ConsentPurpose, ConsentState>();
      // Log order: a later event replaces an earlier one. A withdrawal repeated without a grant in between (the
      // endpoint logs no-op changes too) keeps the time of the first: that is when the consent ended, and when the
      // grace period before withdrawn health data is purged began.
      const previous = purposes.get(event.purpose);
      const continued = !event.granted && previous !== undefined && !previous.event.granted;
      purposes.set(event.purpose, { event, since: continued ? previous.since : event.recordedAt });
      folded.consents.set(event.userId, purposes);
    } else {
      const before = new Date(event.before);
      const known = folded.purges.get(event.userId);
      if (known === undefined || before > known) folded.purges.set(event.userId, before);
    }
  }
  return folded;
}

const claimsOf = (userId: string) => ({ sub: userId, role: 'authenticated' as const });

/**
 * Re-runs one account deletion: the marker (which disables every session, ADR-0002) and revoked devices, as the
 * worker records a deletion it finds only in the log, then the whole 0.13b purge (jobs, rows, Storage objects, Auth
 * user), also if the restored marker says it was complete, because the Storage backup can be older than the database.
 * Resolves to whether the deletion is complete.
 */
async function replayDeletion(deps: ReplayDeps, userId: string): Promise<boolean> {
  await ensureDeletionMarker(deps.purge.db, userId);
  if (deps.workersStopped === true)
    await withWorkerTx(deps.purge.db, userId, (tx) =>
      tx.execute(sql`delete from pgboss.job where data ->> 'userId' = ${userId} and state = 'active'`),
    );
  if (await purgeAccount(deps.purge, userId)) return true;
  const { rows } = await withWorkerTx(deps.purge.db, userId, (tx) =>
    tx.execute<{ done: boolean }>(
      sql`select completed_at is not null as done from app.account_deletions where user_id = app.current_user_id()`,
    ),
  );
  return rows[0]?.done === true;
}

/**
 * Makes sure the user has a profile and settings, as their first request would. The API creates them on a user's
 * first request, so a backup can hold an Auth user without a profile whose later consent is in the log. Resolves to
 * false if the restored Auth has no such user (the profile's foreign key): then there is nothing to hold a consent.
 */
async function ensureProfile(tx: Transaction): Promise<boolean> {
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.execute(
        sql`insert into app.profiles (user_id) values (app.current_user_id()) on conflict do nothing`,
      );
      await savepoint.execute(
        sql`insert into app.user_settings (user_id) values (app.current_user_id()) on conflict do nothing`,
      );
    });
    return true;
  } catch (error) {
    // foreign_key_violation: no Auth user (Drizzle wraps the driver's error in `cause`).
    const code =
      (error as { code?: unknown; cause?: { code?: unknown } }).code ??
      (error as { cause?: { code?: unknown } }).cause?.code;
    if (code === '23503') return false;
    throw error;
  }
}

/**
 * Sets each purpose to its latest event, a withdrawal at its logged time. Skips users the restored Auth doesn't
 * have; creates the profile of one that has no profile yet.
 */
async function replayConsents(deps: ReplayDeps, userId: string, states: Iterable<ConsentState>): Promise<number> {
  return withUserTx(deps.api, claimsOf(userId), async (tx) => {
    if (!(await ensureProfile(tx))) return 0;
    let applied = 0;
    for (const { event, since } of states) {
      await setConsent(tx, event.purpose, event.granted ? event.consentVersion : null, event.source, since);
      applied += 1;
    }
    return applied;
  });
}

/** Applies the whole log to the restored system. Rejects on the first failure; running it again resumes. */
export async function replayPrivacyLog(log: PrivacyLog, deps: ReplayDeps): Promise<ReplaySummary> {
  // Only the log this database belongs to: a log recreated empty after a lost volume would replay nothing.
  await bindPrivacyLog(deps.purge.db, log);
  const { deleted, consents, purges } = await fold(log);
  const purgeHealthData = deps.purgeHealthData;
  if (purgeHealthData === undefined && [...purges.keys()].some((userId) => !deleted.has(userId)))
    throw new Error('The privacy log has health-data purge events, but no health-data purge is configured');

  let pending = 0;
  for (const userId of deleted) if (!(await replayDeletion(deps, userId))) pending += 1;

  let consentCount = 0;
  for (const [userId, purposes] of consents)
    if (!deleted.has(userId)) consentCount += await replayConsents(deps, userId, purposes.values());

  let purgeCount = 0;
  for (const [userId, before] of purges)
    if (!deleted.has(userId)) {
      await purgeHealthData!(userId, before);
      purgeCount += 1;
    }

  return { accounts: deleted.size, pending, consents: consentCount, purges: purgeCount };
}

/**
 * The replay command's exit code for a finished replay: 0 when everything is applied and the API and the worker may
 * start, 2 while deletions are still pending (stay in maintenance mode and run it again). A failed replay exits 1.
 */
export function replayExitCode(summary: ReplaySummary): 0 | 2 {
  return summary.pending > 0 ? 2 : 0;
}
