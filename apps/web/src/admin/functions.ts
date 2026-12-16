import {
  type AdminAuditEntry,
  type AdminAuditLog,
  type AdminUser,
  type AdminUserList,
  type FeatureFlag,
  type FeatureFlagList,
  getAdminAuditLog,
  listAdminUsers,
  listFeatureFlags,
  setAdminUserAiQuota,
  setAdminUserEntitlement,
  setFeatureFlag,
} from '@enduva/api-client';
import { AdminAiQuotaUpdate, AdminEntitlementUpdate, FeatureFlagKey } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

// The admin area's server functions (task 5.3, ADR-0012). The API decides who is an admin, on every request; these
// only pass the session's token and say `forbidden` when the API does, so the page never trusts the browser.

/** A read for the account the page rendered for: the data, or why there is none (`null`: signed out). */
export type AdminRead<T> = T | 'forbidden' | 'account_changed' | null;

export type AdminWrite<T> =
  | { ok: true; value: T }
  | { ok: false; error: 'invalid' | 'not_found' | 'forbidden' | 'unavailable' | 'signed_out' | 'account_changed' };

interface Answer {
  readonly status: number;
  readonly data: unknown;
}

/** Maps an API answer: 200 is the value, 401 drops the session, 403 is `forbidden`. */
async function readOutcome<T>(res: Answer, what: string): Promise<AdminRead<T>> {
  if (res.status === 200) return res.data as T;
  if (res.status === 401) {
    await dropSession();
    return null;
  }
  if (res.status === 403) return 'forbidden';
  console.error(`${what} failed`, res.status);
  throw new Error('Admin data unavailable');
}

async function writeOutcome<T>(call: () => Promise<Answer>): Promise<AdminWrite<T>> {
  try {
    const res = await call();
    if (res.status === 200) return { ok: true, value: res.data as T };
    if (res.status === 401) {
      await dropSession();
      return { ok: false, error: 'signed_out' };
    }
    if (res.status === 400) return { ok: false, error: 'invalid' };
    if (res.status === 403) return { ok: false, error: 'forbidden' };
    if (res.status === 404) return { ok: false, error: 'not_found' };
    return { ok: false, error: 'unavailable' };
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

/** The session's token if it is still the account `userId` the page rendered for. */
function tokenFor(
  session: { accessToken: string } | null,
  userId: string,
): { readonly token: string } | 'signed_out' | 'account_changed' {
  if (session === null) return 'signed_out';
  return readClaims(session.accessToken)?.sub === userId ? { token: session.accessToken } : 'account_changed';
}

/** Users per page of the admin list. */
export const ADMIN_PAGE_SIZE = 25;

const UserScoped = z.object({ userId: z.uuid() });
const UsersInput = z.object({
  userId: z.uuid(),
  q: z.string().trim().max(254).optional(),
  offset: z.int().min(0).max(100_000),
});

/** The feature flags; also what the route asks first, to tell an admin from everyone else. */
export const getAdminFlags = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<AdminRead<FeatureFlagList>> => {
    const access = tokenFor(context.session, userId);
    if (access === 'signed_out') return null;
    if (access === 'account_changed') return access;
    const { token } = access;
    return readOutcome(await listFeatureFlags(api(token)), 'GET /v1/admin/feature-flags');
  });

/** A page of users, found by the beginning of their ID or their exact email. */
export const getAdminUsers = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UsersInput>) => UsersInput.parse(input))
  .handler(async ({ context, data }): Promise<AdminRead<AdminUserList>> => {
    const access = tokenFor(context.session, data.userId);
    if (access === 'signed_out') return null;
    if (access === 'account_changed') return access;
    const { token } = access;
    const q = data.q === undefined || data.q === '' ? {} : { q: data.q };
    return readOutcome(
      await listAdminUsers({ ...q, limit: ADMIN_PAGE_SIZE, offset: data.offset }, api(token)),
      'GET /v1/admin/users',
    );
  });

/** An audit entry as the page lists it: what, whom, who and when; the values stay in the API's log. */
export type AuditEntry = Omit<AdminAuditEntry, 'details'>;

/** The latest admin actions. */
export const getAdminAudit = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<AdminRead<{ entries: AuditEntry[] }>> => {
    const access = tokenFor(context.session, userId);
    if (access === 'signed_out') return null;
    if (access === 'account_changed') return access;
    const { token } = access;
    const log = await readOutcome<AdminAuditLog>(
      await getAdminAuditLog({ limit: 50 }, api(token)),
      'GET /v1/admin/audit-log',
    );
    if (typeof log !== 'object' || log === null) return log;
    return { entries: log.entries.map(({ details: _details, ...entry }) => entry) };
  });

const QuotaInput = z.object({ userId: z.uuid(), targetId: z.uuid(), update: AdminAiQuotaUpdate });
const EntitlementInput = z.object({ userId: z.uuid(), targetId: z.uuid(), update: AdminEntitlementUpdate });
const FlagInput = z.object({ userId: z.uuid(), key: FeatureFlagKey, enabled: z.boolean() });

/** Sets a user's daily AI quota, or goes back to the default (`dailyQuota: null`). */
export const setAdminQuota = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof QuotaInput>) => input)
  .handler(async ({ context, data }): Promise<AdminWrite<AdminUser>> => {
    const input = QuotaInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const access = tokenFor(context.session, input.data.userId);
    if (access === 'signed_out' || access === 'account_changed') return { ok: false, error: access };
    const { token } = access;
    return writeOutcome(() => setAdminUserAiQuota(input.data.targetId, input.data.update, api(token)));
  });

/** Sets a user's manual entitlement. */
export const setAdminEntitlement = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof EntitlementInput>) => input)
  .handler(async ({ context, data }): Promise<AdminWrite<AdminUser>> => {
    const input = EntitlementInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const access = tokenFor(context.session, input.data.userId);
    if (access === 'signed_out' || access === 'account_changed') return { ok: false, error: access };
    const { token } = access;
    return writeOutcome(() => setAdminUserEntitlement(input.data.targetId, input.data.update, api(token)));
  });

/** Switches a feature flag (the AI kill switch). */
export const setAdminFlag = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof FlagInput>) => input)
  .handler(async ({ context, data }): Promise<AdminWrite<FeatureFlag>> => {
    const input = FlagInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const access = tokenFor(context.session, input.data.userId);
    if (access === 'signed_out' || access === 'account_changed') return { ok: false, error: access };
    const { token } = access;
    return writeOutcome(() => setFeatureFlag(input.data.key, { enabled: input.data.enabled }, api(token)));
  });
