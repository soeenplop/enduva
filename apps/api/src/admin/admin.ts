// The admin area's reads and writes (task 5.3, ADR-0012). An admin is a profile with `role = 'admin'`, set only by an
// operator. `assertAdmin` runs first in every admin request; the admin functions in the database check it again, so
// neither check alone opens anything to other users.
import { type AdminAuditEntry, type AdminUser, featureFlagKeys, type FeatureFlag } from '@enduva/contracts';
import { DatabaseError, type Transaction } from '@enduva/db';
import { DrizzleQueryError, sql } from 'drizzle-orm';

import { ProblemException } from '../problem/problem.js';

/** `403 forbidden` unless the transaction's user is an admin. */
export async function assertAdmin(tx: Transaction): Promise<void> {
  const { rows } = await tx.execute<{ admin: boolean }>(sql`select app.is_admin() as admin`);
  if (rows[0]?.admin !== true) throw new ProblemException('forbidden');
}

type UserRow = {
  readonly user_id: string;
  readonly created_at: Date | string;
  readonly last_active_at: Date | string;
  readonly role: AdminUser['role'];
  readonly locale: AdminUser['locale'];
  readonly deletion_requested: boolean;
  readonly suspended: boolean;
  readonly consents: AdminUser['consents'];
  readonly ai_calls_24h: number;
  readonly ai_calls_30d: number;
  readonly ai_tokens_30d: string | number;
  readonly ai_quota_override: number | null;
  readonly tier: AdminUser['tier'];
  readonly manual_tier: AdminUser['tier'] | null;
  readonly manual_valid_until: Date | string | null;
  readonly total: string | number;
};

const iso = (value: Date | string) => new Date(value).toISOString();

function toAdminUser(row: UserRow, defaultQuota: number): AdminUser {
  return {
    id: row.user_id,
    createdAt: iso(row.created_at),
    lastActiveAt: iso(row.last_active_at),
    role: row.role,
    locale: row.locale,
    deletionRequested: row.deletion_requested,
    suspended: row.suspended,
    consents: row.consents,
    aiCalls24h: Number(row.ai_calls_24h),
    aiCalls30d: Number(row.ai_calls_30d),
    aiTokens30d: Number(row.ai_tokens_30d),
    aiQuota: row.ai_quota_override ?? defaultQuota,
    aiQuotaOverride: row.ai_quota_override,
    tier: row.tier,
    manualEntitlement:
      row.manual_tier === null
        ? null
        : {
            tier: row.manual_tier,
            validUntil: row.manual_valid_until === null ? null : iso(row.manual_valid_until),
          },
  };
}

/** A page of users, newest first; `query`: the beginning of a user ID (a full ID finds one). */
export async function adminUsers(
  tx: Transaction,
  options: { readonly query: string | undefined; readonly limit: number; readonly offset: number },
  defaultQuota: number,
): Promise<{ users: AdminUser[]; total: number }> {
  const { rows } = await tx.execute<UserRow>(
    sql`select * from app.admin_users(${options.query ?? null}, ${options.limit}, ${options.offset})`,
  );
  return { users: rows.map((row) => toAdminUser(row, defaultQuota)), total: Number(rows[0]?.total ?? 0) };
}

/** One user; `404 not_found` if there is none. */
export async function adminUser(tx: Transaction, userId: string, defaultQuota: number): Promise<AdminUser> {
  const { users } = await adminUsers(tx, { query: userId, limit: 1, offset: 0 }, defaultQuota);
  const user = users[0];
  if (user?.id !== userId) throw new ProblemException('not_found');
  return user;
}

/** Runs an admin function, mapping an unknown user to `404` and a refused value to `400`. */
async function adminWrite(tx: Transaction, statement: ReturnType<typeof sql>): Promise<void> {
  try {
    await tx.execute(statement);
  } catch (error) {
    const cause = error instanceof DrizzleQueryError ? error.cause : error;
    if (cause instanceof DatabaseError && cause.code === 'P0002') throw new ProblemException('not_found');
    if (cause instanceof DatabaseError && cause.code === '23514') throw new ProblemException('bad_request');
    throw error;
  }
}

export const setAiQuota = (tx: Transaction, userId: string, dailyQuota: number | null) =>
  adminWrite(tx, sql`select app.admin_set_ai_quota(${userId}::uuid, ${dailyQuota}::int)`);

export const setEntitlement = (tx: Transaction, userId: string, tier: AdminUser['tier'], validUntil: string | null) =>
  adminWrite(tx, sql`select app.admin_set_entitlement(${userId}::uuid, ${tier}, ${validUntil}::timestamptz)`);

export const setFeatureFlag = (tx: Transaction, key: FeatureFlag['key'], enabled: boolean) =>
  adminWrite(tx, sql`select app.admin_set_feature_flag(${key}, ${enabled})`);

/** Every known flag; one that was never set is off. */
export async function featureFlags(tx: Transaction): Promise<FeatureFlag[]> {
  const { rows } = await tx.execute<{ key: FeatureFlag['key']; enabled: boolean; updated_at: Date | string }>(
    sql`select key, enabled, updated_at from app.feature_flags`,
  );
  return featureFlagKeys.map((key) => {
    const row = rows.find((r) => r.key === key);
    return { key, enabled: row?.enabled ?? false, updatedAt: row === undefined ? null : iso(row.updated_at) };
  });
}

/** The latest admin actions, newest first. */
export async function auditEntries(tx: Transaction, limit: number): Promise<AdminAuditEntry[]> {
  const { rows } = await tx.execute<{
    id: string;
    created_at: Date | string;
    actor_id: string;
    action: AdminAuditEntry['action'];
    target_user_id: string | null;
    details: Record<string, unknown>;
  }>(
    sql`select id, created_at, actor_id, action, target_user_id, details from app.admin_audit_log
        order by created_at desc, id limit ${limit}`,
  );
  return rows.map((row) => ({
    id: row.id,
    createdAt: iso(row.created_at),
    actorId: row.actor_id,
    action: row.action,
    targetUserId: row.target_user_id,
    details: row.details,
  }));
}
