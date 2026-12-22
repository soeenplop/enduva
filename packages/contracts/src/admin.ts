import * as z from 'zod';

import { consentPurposes } from './consent.js';

// Admin area (task 5.3, ADR-0012): users, AI quotas, entitlements and feature flags, for admins only. Every endpoint
// answers `403 forbidden` to a user who isn't an admin. Data minimisation: no health data, no email, no profile fields
// beyond role and language.

/** The flags the admin area can switch. `ai_kill_switch`: on stops every AI provider call, like missing consent. */
export const featureFlagKeys = ['ai_kill_switch'] as const;
export const FeatureFlagKey = z.enum(featureFlagKeys).meta({ id: 'FeatureFlagKey' });
export type FeatureFlagKey = z.output<typeof FeatureFlagKey>;

export const entitlementTiers = ['free', 'premium'] as const;

export const AdminUsersQuery = z.strictObject({
  q: z
    .string()
    .trim()
    .min(1)
    .max(254)
    .optional()
    .meta({ description: 'The beginning of a user ID, or an exact email address (looked up at Auth, never returned)' }),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type AdminUsersQuery = z.output<typeof AdminUsersQuery>;

export const AdminUser = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    lastActiveAt: z.iso.datetime().meta({
      description: 'Approximate: the latest of the profile change, a device’s last request and the last AI call',
    }),
    role: z.enum(['user', 'admin']),
    locale: z.enum(['de', 'en']),
    deletionRequested: z.boolean(),
    suspended: z.boolean(),
    consents: z.array(z.enum(consentPurposes)).meta({ description: 'The active consents' }),
    aiCalls24h: z.int().min(0).meta({ description: 'AI calls in the last 24 hours (what the quota counts)' }),
    aiCalls30d: z.int().min(0),
    aiTokens30d: z.int().min(0),
    aiQuota: z.int().min(0).meta({ description: 'The AI calls the user may make in any 24 hours' }),
    aiQuotaOverride: z.int().min(0).nullable().meta({ description: 'Set by an admin; null: the default applies' }),
    tier: z.enum(entitlementTiers).meta({ description: 'The best active entitlement; `free` without one' }),
    manualEntitlement: z
      .object({
        tier: z.enum(entitlementTiers),
        validUntil: z.iso.datetime().nullable(),
      })
      .nullable()
      .meta({ description: 'The entitlement set by an admin, if any' }),
  })
  .meta({ id: 'AdminUser' });
export type AdminUser = z.output<typeof AdminUser>;

export const AdminUserList = z
  .object({
    users: z.array(AdminUser),
    total: z.int().min(0).meta({ description: 'Users matching the query' }),
    defaultAiQuota: z.int().min(0).meta({ description: 'AI calls per user in any 24 hours without an override' }),
  })
  .meta({ id: 'AdminUserList' });
export type AdminUserList = z.output<typeof AdminUserList>;

export const AdminAiQuotaUpdate = z
  .strictObject({
    dailyQuota: z
      .int()
      .min(0)
      .max(10_000)
      .nullable()
      .meta({ description: 'AI calls in any 24 hours; null: back to the default' }),
  })
  .meta({ id: 'AdminAiQuotaUpdate' });
export type AdminAiQuotaUpdate = z.output<typeof AdminAiQuotaUpdate>;

export const AdminEntitlementUpdate = z
  .strictObject({
    tier: z.enum(entitlementTiers),
    validUntil: z.iso
      .datetime({ offset: true })
      .nullable()
      .meta({ description: 'When it ends, in the future; null: open-ended' }),
  })
  .meta({ id: 'AdminEntitlementUpdate' });
export type AdminEntitlementUpdate = z.output<typeof AdminEntitlementUpdate>;

export const FeatureFlag = z
  .object({
    key: FeatureFlagKey,
    enabled: z.boolean(),
    updatedAt: z.iso.datetime().nullable().meta({ description: 'Null: never set, so off' }),
  })
  .meta({ id: 'FeatureFlag' });
export type FeatureFlag = z.output<typeof FeatureFlag>;

export const FeatureFlagList = z.object({ flags: z.array(FeatureFlag) }).meta({ id: 'FeatureFlagList' });
export type FeatureFlagList = z.output<typeof FeatureFlagList>;

export const FeatureFlagUpdate = z.strictObject({ enabled: z.boolean() }).meta({ id: 'FeatureFlagUpdate' });
export type FeatureFlagUpdate = z.output<typeof FeatureFlagUpdate>;

export const adminActions = ['ai_quota_set', 'ai_quota_cleared', 'entitlement_set', 'feature_flag_set'] as const;

export const AdminAuditEntry = z
  .object({
    id: z.uuid(),
    createdAt: z.iso.datetime(),
    actorId: z.uuid(),
    action: z.enum(adminActions),
    targetUserId: z.uuid().nullable(),
    details: z.record(z.string(), z.unknown()).meta({ description: 'The new values, and the previous ones' }),
  })
  .meta({ id: 'AdminAuditEntry' });
export type AdminAuditEntry = z.output<typeof AdminAuditEntry>;

export const AdminAuditLog = z.object({ entries: z.array(AdminAuditEntry) }).meta({ id: 'AdminAuditLog' });
export type AdminAuditLog = z.output<typeof AdminAuditLog>;

export const AdminAuditQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
