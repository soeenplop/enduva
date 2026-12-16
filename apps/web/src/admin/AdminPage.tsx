import type { AdminUser, AdminUserList, FeatureFlag } from '@enduva/api-client';
import { keepPreviousData, queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { card, Field, formText, primaryButton, secondaryButton, selectControl } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  ADMIN_PAGE_SIZE,
  type AdminWrite,
  type AuditEntry,
  getAdminAudit,
  getAdminFlags,
  getAdminUsers,
  setAdminEntitlement,
  setAdminFlag,
  setAdminQuota,
} from './functions';

// The admin area (task 5.3, ADR-0012): the AI kill switch, the users with their AI quota and entitlement, and the
// audit log. Only admins reach this page (the route asks the API first); every change is checked by the API again.

export const adminFlagsQuery = (userId: string) =>
  queryOptions({ queryKey: ['admin', userId, 'flags'], queryFn: () => getAdminFlags({ data: { userId } }) });
export const adminUsersQuery = (userId: string, q: string, offset: number) =>
  queryOptions({
    queryKey: ['admin', userId, 'users', q, offset],
    queryFn: () => getAdminUsers({ data: { userId, q, offset } }),
  });
export const adminAuditQuery = (userId: string) =>
  queryOptions({ queryKey: ['admin', userId, 'audit'], queryFn: () => getAdminAudit({ data: { userId } }) });

const dateTime = (iso: string) =>
  new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
const date = (iso: string) => new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' }).format(new Date(iso));
/** The first block of a UUID: enough to tell users apart on the page; the full ID is in the title. */
export const shortId = (id: string) => id.slice(0, 8);

const tierName = (tier: AdminUser['tier']) => (tier === 'premium' ? m.admin_tier_premium() : m.admin_tier_free());

/** The quota input: an integer from 0 to 10,000, or `invalid`. */
export function parseQuota(text: string): number | 'invalid' {
  if (!/^\d{1,5}$/.test(text.trim())) return 'invalid';
  const value = Number(text.trim());
  return value <= 10_000 ? value : 'invalid';
}

/** The entitlement form's update: a date input (`YYYY-MM-DD`, the end of that day in UTC) or none. */
export function entitlementUpdate(
  tier: string,
  validUntil: string,
): { tier: AdminUser['tier']; validUntil: string | null } | 'invalid' {
  if (tier !== 'free' && tier !== 'premium') return 'invalid';
  if (validUntil === '') return { tier, validUntil: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return 'invalid';
  const end = new Date(`${validUntil}T23:59:59.000Z`);
  if (Number.isNaN(end.getTime()) || end.getTime() <= Date.now()) return 'invalid';
  return { tier, validUntil: end.toISOString() };
}

/** One line per audit entry: what, for whom and by whom. */
export function auditLine(entry: AuditEntry): string {
  const action = {
    ai_quota_set: m.admin_action_ai_quota_set,
    ai_quota_cleared: m.admin_action_ai_quota_cleared,
    entitlement_set: m.admin_action_entitlement_set,
    feature_flag_set: m.admin_action_feature_flag_set,
  }[entry.action]();
  const target = entry.targetUserId === null ? [] : [m.admin_audit_target({ user: shortId(entry.targetUserId) })];
  return [action, ...target, m.admin_audit_actor({ actor: shortId(entry.actorId) })].join(' · ');
}

type WriteError = Exclude<AdminWrite<unknown>, { ok: true }>['error'];

const errorText = (error: WriteError) =>
  error === 'invalid'
    ? m.admin_error_invalid()
    : error === 'not_found'
      ? m.admin_error_not_found()
      : m.admin_error_unavailable();

/** Leaves the page when the session ended, changed account or lost its admin role; else returns the message. */
function handleWriteError(error: WriteError): string | undefined {
  if (error === 'signed_out') {
    window.location.assign('/sign-in?redirect=%2Fadmin');
    return undefined;
  }
  if (error === 'account_changed' || error === 'forbidden') {
    window.location.reload();
    return undefined;
  }
  return errorText(error);
}

export function AdminPage({ userId }: Readonly<{ userId: string }>) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader id="admin-title" title={m.admin_title()} subtitle={m.admin_subtitle()} />
      <KillSwitch userId={userId} />
      <Users userId={userId} />
      <AuditLog userId={userId} />
    </div>
  );
}

function KillSwitch({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const query = adminFlagsQuery(userId);
  const flags = useQuery({ ...query, staleTime: 10_000 }).data;
  const flag =
    typeof flags === 'object' && flags !== null ? flags.flags.find((f) => f.key === 'ai_kill_switch') : undefined;
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  async function switchTo(enabled: boolean) {
    setPending(true);
    setError(undefined);
    const result = await setAdminFlag({ data: { userId, key: 'ai_kill_switch', enabled } }).catch(
      (): AdminWrite<FeatureFlag> => ({ ok: false, error: 'unavailable' }),
    );
    setPending(false);
    setConfirming(false);
    if (!result.ok) return setError(handleWriteError(result.error));
    queryClient.setQueryData(query.queryKey, (old) =>
      typeof old === 'object' && old !== null
        ? { flags: old.flags.map((f) => (f.key === result.value.key ? result.value : f)) }
        : old,
    );
    void queryClient.invalidateQueries({ queryKey: adminAuditQuery(userId).queryKey });
  }

  const off = flag?.enabled === true;
  return (
    <section aria-labelledby="admin-flags-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="admin-flags-title" className="text-lead">
        {m.admin_flags_title()}
      </h2>
      {flag === undefined ? (
        <p role="alert" className="text-small text-danger">
          {m.admin_unavailable()}
        </p>
      ) : (
        <>
          <p role="status" className={off ? 'font-semibold text-danger' : 'text-muted'}>
            {off ? m.admin_ai_off() : m.admin_ai_on()}
          </p>
          {flag.updatedAt !== null && (
            <p className="text-small text-muted">{m.admin_updated({ date: dateTime(flag.updatedAt) })}</p>
          )}
          {off ? (
            <button
              type="button"
              className={`${primaryButton} self-start`}
              disabled={pending}
              onClick={() => void switchTo(false)}
            >
              {m.admin_ai_switch_on()}
            </button>
          ) : confirming ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold">{m.admin_ai_switch_confirm()}</p>
              <button type="button" className={primaryButton} disabled={pending} onClick={() => void switchTo(true)}>
                {m.admin_confirm_off()}
              </button>
              <button type="button" className={secondaryButton} disabled={pending} onClick={() => setConfirming(false)}>
                {m.admin_cancel()}
              </button>
            </div>
          ) : (
            <button type="button" className={`${secondaryButton} self-start`} onClick={() => setConfirming(true)}>
              {m.admin_ai_switch_off()}
            </button>
          )}
        </>
      )}
      {error !== undefined && (
        <p role="alert" className="text-small font-semibold text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function Users({ userId }: Readonly<{ userId: string }>) {
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const users = useQuery({ ...adminUsersQuery(userId, q, offset), placeholderData: keepPreviousData });
  const list = typeof users.data === 'object' && users.data !== null ? users.data : undefined;

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQ(formText(new FormData(event.currentTarget), 'q').trim());
    setOffset(0);
  }

  return (
    <section aria-labelledby="admin-users-title" className={`${card} flex flex-col gap-4`}>
      <h2 id="admin-users-title" className="text-lead">
        {m.admin_users_title()}
      </h2>
      <form role="search" onSubmit={search} className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <Field
            label={m.admin_users_search()}
            hint={m.admin_users_search_hint()}
            name="q"
            type="search"
            maxLength={254}
            defaultValue={q}
            autoComplete="off"
          />
        </div>
        <button type="submit" className={`${secondaryButton} mb-6`}>
          {m.admin_users_search_button()}
        </button>
      </form>
      {users.isError && (
        <p role="alert" className="text-small text-danger">
          {m.admin_unavailable()}
        </p>
      )}
      {list !== undefined && <UserList userId={userId} list={list} q={q} offset={offset} onPage={setOffset} />}
    </section>
  );
}

function UserList({
  userId,
  list,
  q,
  offset,
  onPage,
}: Readonly<{ userId: string; list: AdminUserList; q: string; offset: number; onPage: (offset: number) => void }>) {
  if (list.users.length === 0) return <p className="text-muted">{m.admin_users_none()}</p>;
  return (
    <>
      <p className="text-small text-muted">{m.admin_users_count({ count: list.total })}</p>
      <ul className="flex flex-col gap-3">
        {list.users.map((user) => (
          <UserCard
            key={user.id}
            userId={userId}
            user={user}
            defaultQuota={list.defaultAiQuota}
            q={q}
            offset={offset}
          />
        ))}
      </ul>
      {list.total > ADMIN_PAGE_SIZE && (
        <div className="flex gap-3">
          <button
            type="button"
            className={secondaryButton}
            disabled={offset === 0}
            onClick={() => onPage(Math.max(0, offset - ADMIN_PAGE_SIZE))}
          >
            {m.admin_previous()}
          </button>
          <button
            type="button"
            className={secondaryButton}
            disabled={offset + ADMIN_PAGE_SIZE >= list.total}
            onClick={() => onPage(offset + ADMIN_PAGE_SIZE)}
          >
            {m.admin_next()}
          </button>
        </div>
      )}
    </>
  );
}

function UserCard({
  userId,
  user,
  defaultQuota,
  q,
  offset,
}: Readonly<{ userId: string; user: AdminUser; defaultQuota: number; q: string; offset: number }>) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'status' | 'error'; text: string }>();

  async function apply(call: () => Promise<AdminWrite<AdminUser>>) {
    setPending(true);
    setFeedback(undefined);
    const result = await call().catch((): AdminWrite<AdminUser> => ({ ok: false, error: 'unavailable' }));
    setPending(false);
    if (!result.ok) {
      const text = handleWriteError(result.error);
      return text === undefined ? undefined : setFeedback({ kind: 'error', text });
    }
    queryClient.setQueryData(adminUsersQuery(userId, q, offset).queryKey, (old) =>
      typeof old === 'object' && old !== null
        ? { ...old, users: old.users.map((u) => (u.id === result.value.id ? result.value : u)) }
        : old,
    );
    void queryClient.invalidateQueries({ queryKey: adminAuditQuery(userId).queryKey });
    setFeedback({ kind: 'status', text: m.admin_saved() });
  }

  function saveQuota(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const quota = parseQuota(formText(new FormData(event.currentTarget), 'dailyQuota'));
    if (quota === 'invalid') return setFeedback({ kind: 'error', text: m.admin_error_invalid() });
    void apply(() => setAdminQuota({ data: { userId, targetId: user.id, update: { dailyQuota: quota } } }));
  }

  function saveEntitlement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const update = entitlementUpdate(formText(form, 'tier'), formText(form, 'validUntil'));
    if (update === 'invalid') return setFeedback({ kind: 'error', text: m.admin_error_invalid() });
    void apply(() => setAdminEntitlement({ data: { userId, targetId: user.id, update } }));
  }

  const manualUntil = user.manualEntitlement?.validUntil;
  return (
    <li className="flex flex-col gap-3 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <code title={user.id} className="font-mono text-small font-semibold">
          {shortId(user.id)}
        </code>
        {user.role === 'admin' && (
          <span className="text-caption font-semibold text-primary">{m.admin_user_admin()}</span>
        )}
        {user.deletionRequested && (
          <span className="text-caption font-semibold text-danger">{m.admin_user_deletion()}</span>
        )}
        {user.suspended && <span className="text-caption font-semibold text-danger">{m.admin_user_suspended()}</span>}
        <span className="text-small text-muted">{m.admin_user_created({ date: date(user.createdAt) })}</span>
        <span className="text-small text-muted">{m.admin_user_active({ date: dateTime(user.lastActiveAt) })}</span>
      </div>
      <p className="text-small">
        {m.admin_user_consents({
          list: user.consents.length === 0 ? m.admin_user_no_consents() : user.consents.join(', '),
        })}
      </p>
      <p className="text-small">
        {m.admin_user_usage({ day: user.aiCalls24h, quota: user.aiQuota, month: user.aiCalls30d })}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <form onSubmit={saveQuota} className="flex flex-col gap-2" aria-label={m.admin_quota_label()}>
          <Field
            label={m.admin_quota_label()}
            hint={m.admin_quota_hint({ quota: defaultQuota })}
            name="dailyQuota"
            type="number"
            inputMode="numeric"
            min={0}
            max={10_000}
            required
            defaultValue={user.aiQuota}
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryButton} disabled={pending}>
              {m.admin_quota_save()}
            </button>
            {user.aiQuotaOverride !== null && (
              <button
                type="button"
                className={secondaryButton}
                disabled={pending}
                onClick={() =>
                  void apply(() => setAdminQuota({ data: { userId, targetId: user.id, update: { dailyQuota: null } } }))
                }
              >
                {m.admin_quota_reset()}
              </button>
            )}
          </div>
        </form>
        <form onSubmit={saveEntitlement} className="flex flex-col gap-2" aria-label={m.admin_tier_label()}>
          <Field
            label={m.admin_tier_label()}
            hint={m.admin_tier_current({ tier: tierName(user.tier) })}
            control={(id) => (
              <select
                id={id}
                name="tier"
                className={selectControl}
                defaultValue={user.manualEntitlement?.tier ?? 'free'}
              >
                <option value="free">{m.admin_tier_free()}</option>
                <option value="premium">{m.admin_tier_premium()}</option>
              </select>
            )}
          />
          <Field
            label={m.admin_valid_until()}
            name="validUntil"
            type="date"
            defaultValue={manualUntil === undefined || manualUntil === null ? '' : manualUntil.slice(0, 10)}
          />
          <button type="submit" className={`${primaryButton} self-start`} disabled={pending}>
            {m.admin_tier_save()}
          </button>
        </form>
      </div>
      {feedback !== undefined && (
        <p
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          className={`text-small font-semibold ${feedback.kind === 'error' ? 'text-danger' : 'text-success'}`}
        >
          {feedback.text}
        </p>
      )}
    </li>
  );
}

function AuditLog({ userId }: Readonly<{ userId: string }>) {
  const audit = useQuery({ ...adminAuditQuery(userId), staleTime: 10_000 });
  const entries = typeof audit.data === 'object' && audit.data !== null ? audit.data.entries : undefined;
  return (
    <section aria-labelledby="admin-audit-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="admin-audit-title" className="text-lead">
        {m.admin_audit_title()}
      </h2>
      {audit.isError && (
        <p role="alert" className="text-small text-danger">
          {m.admin_unavailable()}
        </p>
      )}
      {entries?.length === 0 && <p className="text-muted">{m.admin_audit_none()}</p>}
      {entries !== undefined && entries.length > 0 && (
        <ol className="flex flex-col gap-2">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-col text-small sm:flex-row sm:gap-3">
              <time dateTime={entry.createdAt} className="shrink-0 text-muted">
                {dateTime(entry.createdAt)}
              </time>
              <span>{auditLine(entry)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
