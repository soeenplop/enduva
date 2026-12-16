import { Body, Controller, Get, Header, Inject, Param, ParseUUIDPipe, Put, Query, Req } from '@nestjs/common';
import {
  AdminAiQuotaUpdate,
  type AdminAuditLog,
  AdminAuditQuery,
  AdminEntitlementUpdate,
  type AdminUser,
  type AdminUserList,
  AdminUsersQuery,
  type FeatureFlag,
  FeatureFlagKey,
  type FeatureFlagList,
  FeatureFlagUpdate,
} from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';

import { AI_DAILY_QUOTA } from '../ai/tokens.js';
import { SUPABASE_AUTH } from '../auth/auth.guard.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';
import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import {
  adminUser,
  adminUsers,
  assertAdmin,
  auditEntries,
  featureFlags,
  setAiQuota,
  setEntitlement,
  setFeatureFlag,
} from './admin.js';

/**
 * The admin area (task 5.3, ADR-0012): users, AI quotas, entitlements, feature flags (the AI kill switch) and the
 * audit log. Every handler checks that the user is an admin before anything else (`403 forbidden`); the database's
 * admin functions check it again and write the audit entries.
 */
@Controller('admin')
export class AdminController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(SUPABASE_AUTH) private readonly auth: SupabaseAuth | undefined,
    @Inject(AI_DAILY_QUOTA) private readonly defaultQuota: number,
  ) {}

  /**
   * An email in `q` is looked up at Auth, so no database connection is held while Auth answers (`OwnTransactions`):
   * the admin check runs first in its own transaction, so a non-admin never makes the API call Auth.
   */
  @Get('users')
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async users(@Req() request: IdentifiedRequest, @Query() query: unknown): Promise<AdminUserList> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    await withRequestUser(this.db, claims, assertAdmin);
    const parsed = AdminUsersQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { q, limit, offset } = parsed.data;
    let idPrefix = q;
    if (q?.includes('@') === true) {
      const userId = await this.userIdByEmail(q);
      if (userId === undefined) return { users: [], total: 0, defaultAiQuota: this.defaultQuota };
      idPrefix = userId;
    }
    const page = await withRequestUser(this.db, claims, async (tx) => {
      await assertAdmin(tx);
      return adminUsers(tx, { query: idPrefix, limit, offset }, this.defaultQuota);
    });
    return { ...page, defaultAiQuota: this.defaultQuota };
  }

  @Put('users/:id/ai-quota')
  @Header('Cache-Control', 'no-store')
  async setAiQuota(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<AdminUser> {
    await assertAdmin(tx);
    const parsed = AdminAiQuotaUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await setAiQuota(tx, id, parsed.data.dailyQuota);
    return adminUser(tx, id, this.defaultQuota);
  }

  @Put('users/:id/entitlement')
  @Header('Cache-Control', 'no-store')
  async setEntitlement(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<AdminUser> {
    await assertAdmin(tx);
    const parsed = AdminEntitlementUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { tier, validUntil } = parsed.data;
    if (validUntil !== null && Date.parse(validUntil) <= Date.now()) throw new ProblemException('bad_request');
    await setEntitlement(tx, id, tier, validUntil);
    return adminUser(tx, id, this.defaultQuota);
  }

  @Get('feature-flags')
  @Header('Cache-Control', 'no-store')
  async flags(@RequestTx() tx: Transaction): Promise<FeatureFlagList> {
    await assertAdmin(tx);
    return { flags: await featureFlags(tx) };
  }

  @Put('feature-flags/:key')
  @Header('Cache-Control', 'no-store')
  async setFlag(@RequestTx() tx: Transaction, @Param('key') key: string, @Body() body: unknown): Promise<FeatureFlag> {
    await assertAdmin(tx);
    const flag = FeatureFlagKey.safeParse(key);
    if (!flag.success) throw new ProblemException('not_found');
    const parsed = FeatureFlagUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    await setFeatureFlag(tx, flag.data, parsed.data.enabled);
    return (await featureFlags(tx)).find((f) => f.key === flag.data)!;
  }

  @Get('audit-log')
  @Header('Cache-Control', 'no-store')
  async auditLog(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<AdminAuditLog> {
    await assertAdmin(tx);
    const parsed = AdminAuditQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    return { entries: await auditEntries(tx, parsed.data.limit) };
  }

  /** The ID of the Auth user with exactly this email (case-insensitive); `503 auth_unavailable` without Auth. */
  private async userIdByEmail(email: string): Promise<string | undefined> {
    if (this.auth === undefined) throw new ProblemException('auth_unavailable');
    const wanted = email.toLowerCase();
    for await (const user of this.auth.allUsers()) if (user.email?.toLowerCase() === wanted) return user.id;
    return undefined;
  }
}
