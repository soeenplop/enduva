import type { AdminUser, AdminUserList, FeatureFlagList } from '@enduva/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { isNotFound, isRedirect } from '@tanstack/react-router';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The server functions are the only way the page reaches the API; here they answer what each test needs.
const getAdminFlags = vi.fn();
vi.mock('../src/admin/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/admin/functions')>()),
  getAdminFlags: (...args: unknown[]) => getAdminFlags(...args),
}));

const { AdminPage, adminAuditQuery, adminFlagsQuery, adminUsersQuery, auditLine, entitlementUpdate, parseQuota } =
  await import('../src/admin/AdminPage');
const { Route } = await import('../src/routes/admin');
const { m } = await import('../src/paraglide/messages.js');

const ADMIN = '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f';
const TARGET = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

const user: AdminUser = {
  id: TARGET,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastActiveAt: '2026-12-15T08:30:00.000Z',
  role: 'user',
  locale: 'de',
  deletionRequested: false,
  suspended: false,
  consents: ['ai_coach', 'health_data'],
  aiCalls24h: 3,
  aiCalls30d: 41,
  aiTokens30d: 12_000,
  aiQuota: 50,
  aiQuotaOverride: 50,
  tier: 'premium',
  manualEntitlement: { tier: 'premium', validUntil: '2027-01-31T23:59:59.000Z' },
};
const list: AdminUserList = { users: [user], total: 1, defaultAiQuota: 20 };
const flags = (enabled: boolean): FeatureFlagList => ({
  flags: [{ key: 'ai_kill_switch', enabled, updatedAt: enabled ? '2026-12-16T07:00:00.000Z' : null }],
});

function render(state: { flags: FeatureFlagList; users?: AdminUserList }): string {
  const client = new QueryClient();
  client.setQueryData(adminFlagsQuery(ADMIN).queryKey, state.flags);
  client.setQueryData(adminUsersQuery(ADMIN, '', 0).queryKey, state.users ?? list);
  client.setQueryData(adminAuditQuery(ADMIN).queryKey, () => ({
    entries: [
      {
        id: '1',
        createdAt: '2026-12-16T07:00:00.000Z',
        actorId: ADMIN,
        action: 'ai_quota_set',
        targetUserId: TARGET,
      } as const,
    ],
  }));
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(AdminPage, { userId: ADMIN })),
  );
}

const escaped = (text: string) => text.replaceAll('&', '&amp;');

describe('AdminPage', () => {
  it('offers to switch AI off while it is on, and says it is off once switched', () => {
    const on = render({ flags: flags(false) });
    expect(on).toContain(escaped(m.admin_ai_on()));
    expect(on).toContain(m.admin_ai_switch_off());
    expect(on).not.toContain(m.admin_ai_switch_on());

    const off = render({ flags: flags(true) });
    expect(off).toContain(escaped(m.admin_ai_off()));
    expect(off).toContain(m.admin_ai_switch_on());
  });

  it('shows a user’s ID, consents, AI usage, quota and entitlement, and nothing else about them', () => {
    const html = render({ flags: flags(false) });
    expect(html).toContain(`title="${TARGET}"`);
    expect(html).toContain('ai_coach, health_data');
    expect(html).toContain(m.admin_user_usage({ day: 3, quota: 50, month: 41 }));
    expect(html).toContain(m.admin_quota_hint({ quota: 20 }));
    expect(html).toContain('value="50"');
    expect(html).toContain(m.admin_quota_reset());
    expect(html).toContain(m.admin_tier_current({ tier: m.admin_tier_premium() }));
    expect(html).toContain('value="2027-01-31"');
  });

  it('offers no reset for a user on the default quota', () => {
    const html = render({
      flags: flags(false),
      users: { ...list, users: [{ ...user, aiQuota: 20, aiQuotaOverride: null }] },
    });
    expect(html).not.toContain(m.admin_quota_reset());
  });

  it('says when no user matches', () => {
    expect(render({ flags: flags(false), users: { ...list, users: [], total: 0 } })).toContain(m.admin_users_none());
  });

  it('lists the audit log with who did what for whom', () => {
    const html = render({ flags: flags(false) });
    expect(html).toContain(m.admin_audit_title());
    expect(html).toContain(escaped(m.admin_action_ai_quota_set()));
    expect(html).toContain(m.admin_audit_target({ user: TARGET.slice(0, 8) }));
    expect(html).toContain(m.admin_audit_actor({ actor: ADMIN.slice(0, 8) }));
  });
});

describe('admin form values', () => {
  it('accepts a quota from 0 to 10,000 only', () => {
    expect(parseQuota('0')).toBe(0);
    expect(parseQuota(' 250 ')).toBe(250);
    expect(parseQuota('10000')).toBe(10_000);
    for (const text of ['', '-1', '1.5', '10001', 'abc']) expect(parseQuota(text)).toBe('invalid');
  });

  it('turns the entitlement form into an update ending that day, or open-ended', () => {
    expect(entitlementUpdate('premium', '')).toEqual({ tier: 'premium', validUntil: null });
    expect(entitlementUpdate('free', '2999-01-31')).toEqual({ tier: 'free', validUntil: '2999-01-31T23:59:59.000Z' });
    expect(entitlementUpdate('premium', '2020-01-01')).toBe('invalid');
    expect(entitlementUpdate('gold', '')).toBe('invalid');
  });

  it('names a feature flag change without a target user', () => {
    expect(
      auditLine({
        id: '2',
        createdAt: '2026-12-16T07:00:00.000Z',
        actorId: ADMIN,
        action: 'feature_flag_set',
        targetUserId: null,
      }),
    ).toBe(`${m.admin_action_feature_flag_set()} · ${m.admin_audit_actor({ actor: ADMIN.slice(0, 8) })}`);
  });
});

describe('/admin route', () => {
  const loader = Route.options.loader as unknown as (args: object) => Promise<unknown>;
  const run = () =>
    loader({
      context: { queryClient: new QueryClient(), userId: ADMIN },
      location: { href: '/admin' },
    }).then(
      () => 'loaded',
      (error: unknown) => error,
    );

  beforeEach(() => getAdminFlags.mockReset());

  it('answers 404 to a user the API doesn’t know as an admin', async () => {
    getAdminFlags.mockResolvedValue('forbidden');
    expect(isNotFound(await run())).toBe(true);
  });

  it('sends a signed-out browser to sign-in', async () => {
    getAdminFlags.mockResolvedValue(null);
    const outcome = await run();
    expect(isRedirect(outcome)).toBe(true);
  });

  it('loads for an admin', async () => {
    getAdminFlags.mockResolvedValue(flags(false));
    expect(await run()).toBe('loaded');
    expect(getAdminFlags).toHaveBeenCalledWith({ data: { userId: ADMIN } });
  });

  it('sends a signed-out visitor to sign-in before asking the API', () => {
    const beforeLoad = Route.options.beforeLoad as unknown as (args: object) => unknown;
    let thrown: unknown;
    try {
      beforeLoad({ context: { viewer: null }, location: { href: '/admin' } });
    } catch (error) {
      thrown = error;
    }
    expect(isRedirect(thrown)).toBe(true);
    expect(getAdminFlags).not.toHaveBeenCalled();
  });
});
