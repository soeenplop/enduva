// Privacy-log replay (task G1.3, ADR-0007): applies the ENTIRE privacy event log to a restored system (Supabase
// database + Storage) before any API or worker serves it. Not only the events after the backup: a deletion marker
// can predate the backup while its purge landed after it. Every step is idempotent, so replaying twice changes
// nothing, and a replay that fails anywhere (crash, Storage or Auth down) completes when it is run again.
import type { ConsentPurpose } from '@enduva/contracts';
import { type Database, type Transaction, withUserTx, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { purgeAccount, type PurgeDeps } from '../account-deletion/purge.js';
import { ensureDeletionMarker } from '../account-deletion/reconcile.js';
import { bindInstance, PrivacyLogMismatchError, PrivacyLogUnboundError, readBinding } from './binding.js';
import { setConsent } from '../consent/consent.js';
import type { LoggedEvent, PrivacyLog } from './log.js';

export interface ReplayDeps {
  /** As the API login: sets consents (and creates a missing profile), under RLS like a request of that user. */
  readonly api: Database;
  /** The account purge (src/account-deletion), as the worker login. */
  readonly purge: PurgeDeps;
  /**
   * Applies a logged purge: deletes the user's health data created before `before` (exact timestamp text) in the
   * database and Storage (`replayHealthDataPurge` in src/consent/health-purge.ts). Replay refuses a log with purge
   * events while it is missing.
   */
  readonly purgeHealthData?: (userId: string, before: string) => Promise<unknown>;
  /**
   * No worker runs (the restore procedure): a restored `active` job is stale, not running, and is deleted with the
   * user's other jobs instead of keeping the deletion pending until a worker finishes it.
   */
  readonly workersStopped?: boolean;
  /**
   * The identity of the log to replay, named by an operator, for a restored database that isn't bound to a log yet
   * (ADR-0007). Ignored when the database is bound: then only its bound log is replayed.
   */
  readonly expectedInstance?: string;
}

export interface ReplaySummary {
  /** Deleted accounts purged again. */
  readonly accounts: number;
  /** Of those, the ones still pending: a restored `active` job of the user is left (the worker completes them). */
  readonly pending: number;
  /** Users × purposes whose latest consent was applied. */
  readonly consents: number;
  /** Users whose latest logged health-data purge was applied again. */
  readonly purges: number;
}

type ConsentEvent = Extract<LoggedEvent, { type: 'consent_change' }>;

/** A purpose's latest event, since when that state holds, and the grant before it (see `fold`). */
interface ConsentState {
  readonly event: ConsentEvent;
  /** Exact Postgres timestamp text of when the state began (preserves microsecond precision). */
  readonly since: string;
  /**
   * For a withdrawn state: the exact logged timestamps of every withdrawal since the last logged grant, oldest first
   * (`since` is the first). A grant the restored database holds from while logging was off can fall between them.
   */
  readonly withdrawals: readonly string[];
  /** The latest grant at or before `event`, if the log has one. */
  readonly lastGrant: ConsentEvent | undefined;
  /**
   * For a granted state: when the withdrawn state that this grant (or an earlier grant still in effect) ended began,
   * exact text, if the log has one. A grant the restored database holds from before that time was withdrawn then.
   */
  readonly endedWithdrawal: { readonly at: string; readonly source: ConsentEvent['source'] } | undefined;
}

/** What the log says, folded per user: the outcome doesn't depend on the order users are replayed in. */
interface Folded {
  readonly deleted: Set<string>;
  /** The latest consent event per user and purpose. */
  readonly consents: Map<string, Map<ConsentPurpose, ConsentState>>;
  /** The latest purge per user (its cutoff, as logged): purging everything up to it covers every earlier purge. */
  readonly purges: Map<string, { readonly at: Date; readonly before: string }>;
}

async function fold(log: PrivacyLog, instance: string): Promise<Folded> {
  const folded: Folded = { deleted: new Set(), consents: new Map(), purges: new Map() };
  for await (const event of log.events({ expectedInstance: instance })) {
    if (event.type === 'account_deletion') folded.deleted.add(event.userId);
    else if (event.type === 'consent_change') {
      const purposes = folded.consents.get(event.userId) ?? new Map<ConsentPurpose, ConsentState>();
      // Log order: a later event replaces an earlier one. A withdrawal repeated without a grant in between (the
      // endpoint logs no-op changes too) keeps the time of the first: that is when the consent ended, and when the
      // grace period before withdrawn health data is purged began. A grant ends that period; the next withdrawal
      // starts a new one.
      const previous = purposes.get(event.purpose);
      const continued = !event.granted && previous !== undefined && !previous.event.granted;
      purposes.set(event.purpose, {
        event,
        since: continued ? previous.since : event.recordedAtText,
        withdrawals: event.granted
          ? []
          : continued
            ? [...previous.withdrawals, event.recordedAtText]
            : [event.recordedAtText],
        lastGrant: event.granted ? event : previous?.lastGrant,
        endedWithdrawal: !event.granted
          ? undefined
          : previous !== undefined && !previous.event.granted
            ? { at: previous.since, source: previous.event.source }
            : previous?.endedWithdrawal,
      });
      folded.consents.set(event.userId, purposes);
    } else {
      const at = new Date(event.before);
      const known = folded.purges.get(event.userId);
      if (known === undefined || at >= known.at) folded.purges.set(event.userId, { at, before: event.before });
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
 * Sets one purpose to its latest state, unless the restored database holds a newer change of it (see below). A grant: as the endpoint would (an active grant of that version stays). A
 * withdrawal: an active grant is withdrawn at the time the withdrawn state began. If nothing is active and the restored
 * rows end before that time (the backup holds an older withdrawal, and the user granted again and withdrew after the
 * backup), the later period is restored as a row of its own: the last logged grant, withdrawn at that time. So the
 * latest withdrawal on record is always the one that began the current withdrawn state, and the grace period before
 * withdrawn health data is purged runs from it.
 */
async function replayConsent(
  tx: Transaction,
  { event, since, withdrawals, lastGrant, endedWithdrawal }: ConsentState,
): Promise<void> {
  // Last writer wins across the log and the restored database. While logging was off (ADR-0007 → Modes) changes
  // reached the database but not the log; one the backup holds that is newer than the purpose's latest logged event
  // stands. On equal times a withdrawal wins. In enabled mode the database is never newer except by the change's own
  // commit (a withdrawal is stamped after its log write), which already shows the logged state.
  const { rows: latest } = await tx.execute<{ newer: boolean }>(
    sql`select coalesce(
              greatest(max(granted_at), max(revoked_at)) > ${event.recordedAtText}::timestamptz
              or (${event.granted} and max(revoked_at) = ${event.recordedAtText}::timestamptz),
              false) as newer
        from app.consents where user_id = app.current_user_id() and purpose = ${event.purpose}`,
  );
  if (latest[0]?.newer === true) return;
  if (event.granted) {
    // The backup can hold a grant from before a withdrawal the log has: that grant ended when the withdrawal began
    // (otherwise a re-grant of the same version would be a no-op and the withdrawn period, and with it the grace period
    // and any purge after it, would vanish from the consent record). Compared in Postgres for microsecond precision.
    if (endedWithdrawal !== undefined) {
      const { rows: stale } = await tx.execute(
        sql`select from app.consents
            where user_id = app.current_user_id() and purpose = ${event.purpose} and revoked_at is null
              and granted_at < ${endedWithdrawal.at}::timestamptz`,
      );
      if (stale.length > 0)
        await setConsent(tx, event.purpose, null, endedWithdrawal.source, { revokedAt: endedWithdrawal.at });
    }
    await setConsent(tx, event.purpose, event.consentVersion, event.source, { grantedAt: since });
    return;
  }
  // The withdrawn state began with the first logged withdrawal at or after the latest grant on record, logged or
  // restored: a grant the backup holds from while logging was off ended the earlier withdrawn state, so a withdrawal
  // logged before it must not start the grace period (that would shorten it, possibly to nothing). Comparisons run in
  // Postgres so stored microsecond precision is preserved. And a logged grant is reconstructed only if it is newer
  // than any restored withdrawal, so a later no-op withdrawal cannot recreate an obsolete grant and restart the clock.
  const withdrawalsJson = JSON.stringify(withdrawals);
  const lastGrantAt = lastGrant?.recordedAtText ?? null;
  const { rows } = await tx.execute<{
    active: boolean;
    began: string;
    covered: boolean;
    can_reconstruct: boolean;
  }>(
    sql`with state as (
          select
            coalesce(bool_or(revoked_at is null), false) as active,
            max(granted_at) as max_granted,
            max(revoked_at) as max_revoked
          from app.consents
          where user_id = app.current_user_id() and purpose = ${event.purpose}
        ),
        chosen as (
          select coalesce(
            (select t.w::timestamptz
             from jsonb_array_elements_text(${withdrawalsJson}::jsonb) with ordinality as t(w, ord)
             cross join state
             where state.max_granted is null or t.w::timestamptz >= state.max_granted
             order by t.ord limit 1),
            ${since}::timestamptz
          ) as began
        )
        select
          state.active,
          to_char(chosen.began at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as began,
          coalesce((
            select bool_or(revoked_at >= chosen.began)
            from app.consents
            where user_id = app.current_user_id() and purpose = ${event.purpose}
          ), false) as covered,
          case
            when ${lastGrantAt}::timestamptz is null then false
            when state.max_revoked is null then true
            else ${lastGrantAt}::timestamptz > state.max_revoked
          end as can_reconstruct
        from state, chosen`,
  );
  const { active = false, began = since, covered = false, can_reconstruct: canReconstruct = false } = rows[0] ?? {};
  if (!active && !covered && canReconstruct && lastGrant !== undefined)
    await setConsent(tx, event.purpose, lastGrant.consentVersion, lastGrant.source, {
      grantedAt: lastGrant.recordedAtText,
    });
  await setConsent(tx, event.purpose, null, event.source, { revokedAt: began });
}

/**
 * Sets each purpose to its latest event, a withdrawal at the time it began. Skips users the restored Auth doesn't
 * have; creates the profile of one that has no profile yet.
 */
async function replayConsents(deps: ReplayDeps, userId: string, states: Iterable<ConsentState>): Promise<number> {
  return withUserTx(deps.api, claimsOf(userId), async (tx) => {
    if (!(await ensureProfile(tx))) return 0;
    let applied = 0;
    for (const state of states) {
      await replayConsent(tx, state);
      applied += 1;
    }
    return applied;
  });
}

/**
 * The identity of the log the restored database is bound to. A database restored from before its first binding has
 * none: then only an operator who names the expected log (`expectedInstance`, read from the log they verified) binds
 * it, and only to that log.
 */
async function establishBinding(deps: ReplayDeps, log: PrivacyLog): Promise<string> {
  try {
    return await readBinding(deps.purge.db);
  } catch (error) {
    if (!(error instanceof PrivacyLogUnboundError) || deps.expectedInstance === undefined) throw error;
    if ((await log.instanceId()) !== deps.expectedInstance) throw new PrivacyLogMismatchError();
    const expected = deps.expectedInstance;
    await withWorkerScanTx(deps.purge.db, (tx) => bindInstance(tx, expected));
    return expected;
  }
}

/** Applies the whole log to the restored system. Rejects on the first failure; running it again resumes. */
export async function replayPrivacyLog(log: PrivacyLog, deps: ReplayDeps): Promise<ReplaySummary> {
  // Only the log this database belongs to: a log recreated empty after a lost volume would replay nothing.
  const instance = await establishBinding(deps, log);
  const { deleted, consents, purges } = await fold(log, instance);
  const purgeHealthData = deps.purgeHealthData;
  if (purgeHealthData === undefined && [...purges.keys()].some((userId) => !deleted.has(userId)))
    throw new Error('The privacy log has health-data purge events, but no health-data purge is configured');

  let pending = 0;
  for (const userId of deleted) if (!(await replayDeletion(deps, userId))) pending += 1;

  let consentCount = 0;
  for (const [userId, purposes] of consents)
    if (!deleted.has(userId)) consentCount += await replayConsents(deps, userId, purposes.values());

  // Each logged purge is applied on the log's word; a failure rejects the replay, which then exits 1 and is run again.
  let purgeCount = 0;
  for (const [userId, { before }] of purges)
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
