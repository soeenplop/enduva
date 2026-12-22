import { predictedHrMax } from '@enduva/domain';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { helpUrl } from '../about/links';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale, setLocale } from '../paraglide/runtime.js';
import {
  type AccountDeletionResult,
  deleteAccount,
  watchLinked,
  getAppleDeletionStatus,
  type Profile,
  startAppleReauth,
  type ProfileSave,
  updateProfile,
} from '../profile/functions';
import { type DataExportResult, getExportStatus, startExport } from '../profile/data-export';
import { appleDeletionGate } from '../profile/apple-gate';
import { profileChanges } from '../profile/changes';
import { profileQuery } from '../profile/queries';
import { viewerQuery } from '../auth/queries';
import { ConsentCards } from '../consent/ConsentCard';
import { consentsQuery } from '../consent/queries';
import { GoalsField } from '../profile/GoalsField';
import { PageHeader } from '../components/PageHeader';
import { HevySection } from '../integrations/HevySection';
import { PrivacyZonesSection } from '../shares/PrivacyZonesSection';
import { privacyZonesQuery } from '../shares/queries';
import { ThresholdsSection } from '../training-load/ThresholdsSection';

export const Route = createFileRoute('/profile')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  // Always asks again on entering: a cached profile may belong to a session that was revoked, or to another account.
  loader: async ({ context, location }) => {
    const profile = await context.queryClient.fetchQuery({ ...profileQuery, staleTime: 0 });
    // The consents and privacy zones of the account the profile belongs to; another tab may have switched accounts in between.
    const [consents, zones] =
      profile === null
        ? [null, null]
        : await Promise.all([
            context.queryClient.fetchQuery({ ...consentsQuery(profile.me.id), staleTime: 0 }),
            // A failed zones fetch only affects their card, which shows its own error; the rest of the profile loads.
            context.queryClient
              .fetchQuery({ ...privacyZonesQuery(profile.me.id), staleTime: 0 })
              .catch(() => undefined),
          ]);
    if (consents === 'account_changed' || zones === 'account_changed') throw redirect({ href: location.href });
    if (profile === null || consents === null || zones === null) {
      // The API refused the session and the server dropped it. The cached viewer must go too, or /sign-in would
      // send the browser straight back here.
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      context.queryClient.removeQueries({ queryKey: profileQuery.queryKey });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    // Another tab signed in as someone else: the header follows the account this page now shows.
    if (profile.me.id !== context.viewer?.id)
      context.queryClient.setQueryData(viewerQuery.queryKey, () => ({ id: profile.me.id, email: profile.email }));
  },
  head: () => ({ meta: [{ title: `${m.profile_title()} · ${m.meta_title()}` }] }),
  component: ProfilePage,
});

/**
 * The IANA zones the browser knows, always including the saved one. Before hydration only the saved zone is rendered,
 * because the server's and the browser's zone lists can differ and would break hydration.
 */
function timeZones(current: string, hydrated: boolean): string[] {
  if (!hydrated) return [current];
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes(current) ? zones : [current, ...zones];
}

function ProfilePage() {
  const profile = useSuspenseQuery(profileQuery).data;
  const [deleted, setDeleted] = useState(false);
  // Checked first: once the account is deleted, a refetch finds the session gone, which is expected here.
  if (deleted) return <AccountDeleted />;
  // A later refetch (focus, reconnect) found the session gone.
  return profile === null ? <SignedOut /> : <ProfileForm profile={profile} onDeleted={() => setDeleted(true)} />;
}

function AccountDeleted() {
  return (
    <section role="status" className="flex max-w-md flex-col gap-4">
      <p>{m.profile_deleted()}</p>
      <a href="/" className="self-start font-semibold underline">
        {m.profile_deleted_home()}
      </a>
    </section>
  );
}

/** A document load, so no router or query state of the old session survives. */
function SignedOut() {
  useEffect(() => window.location.assign('/sign-in?redirect=%2Fprofile'), []);
  return null;
}

function ProfileForm({ profile, onDeleted }: Readonly<{ profile: Profile; onDeleted: () => void }>) {
  const watch = useQuery({ queryKey: ['watch', profile.me.id], queryFn: () => watchLinked({ data: profile.me.id }) });
  const queryClient = useQueryClient();
  const { data: viewer } = useQuery(viewerQuery);
  // A refetch brought another account's profile (another tab signed in): the header follows it.
  useEffect(() => {
    if (viewer?.id !== profile.me.id)
      queryClient.setQueryData(viewerQuery.queryKey, () => ({ id: profile.me.id, email: profile.email }));
  }, [queryClient, viewer?.id, profile]);
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<'saved' | 'conflict' | 'invalid' | 'consent_required' | 'unavailable'>();
  // The loader fetched them on entering the page: no second fetch while it hydrates, which could already run with
  // another account's session (another tab signed in) and empty the cards of the account this page still shows.
  const consentList = useQuery({ ...consentsQuery(profile.me.id), staleTime: 30_000 }).data;
  const consents = Array.isArray(consentList) ? consentList : [];
  const healthData = consents.some((consent) => consent.purpose === 'health_data' && consent.granted);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const patch = profileChanges(new FormData(event.currentTarget), profile.me, healthData);
    if (Object.keys(patch).length === 0) return setStatus('saved');
    setPending(true);
    const saved = await updateProfile({ data: { userId: profile.me.id, etag: profile.etag, patch } }).catch(
      (): ProfileSave => ({
        ok: false,
        error: 'unavailable',
      }),
    );
    setPending(false);
    // The tab has moved on to another account since this save started (a refetch after another tab signed in): its
    // answer belongs to that earlier account and is dropped, cache, status and language alike.
    if (queryClient.getQueryData(profileQuery.queryKey)?.me.id !== profile.me.id) return;
    if (!saved.ok && saved.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
    // This browser is signed in as another account now: nothing was saved; show that account's page.
    if (!saved.ok && saved.error === 'account_changed') return window.location.reload();
    const latest = 'profile' in saved ? saved.profile : undefined;
    if (latest !== undefined) queryClient.setQueryData(profileQuery.queryKey, latest);
    if (saved.ok && patch.foodSearch) queryClient.removeQueries({ queryKey: ['foods', profile.me.id] });
    if (
      saved.ok &&
      (patch.hrMaxFormula !== undefined ||
        patch.loadModel !== undefined ||
        patch.sex !== undefined ||
        patch.birthDate !== undefined)
    ) {
      void queryClient.invalidateQueries({ queryKey: ['training-load', profile.me.id] });
      void queryClient.invalidateQueries({ queryKey: ['thresholds-settings', profile.me.id] });
    }
    setStatus(saved.ok ? 'saved' : saved.error);
    // A changed language takes effect at once: the locale cookie is set and the page reloads.
    if (saved.ok && patch.locale !== undefined && patch.locale !== getLocale()) void setLocale(patch.locale);
  }

  const { me } = profile;
  const message = {
    conflict: m.profile_error_conflict,
    invalid: m.profile_error_invalid,
    consent_required: m.profile_error_consent,
    unavailable: m.profile_error_unavailable,
  };
  return (
    <>
      {/* The account's email is in the shell (sidebar, phone menu), as in the Stitch design. */}
      <PageHeader
        id="profile-title"
        title={m.profile_title()}
        actions={
          <span className="inline-flex items-center gap-1 rounded-pill bg-surface-muted px-2 py-1 text-caption font-semibold text-primary">
            <span aria-hidden="true" className="size-1.5 rounded-pill bg-primary" />
            {m.profile_plan_badge()}
          </span>
        }
      />
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 lg:gap-6">
        {me.onboardingCompletedAt === null && (
          <p className="rounded-lg border border-border bg-surface-muted p-4">
            {m.profile_onboarding_notice()}{' '}
            <a href="/onboarding" className="font-semibold underline">
              {m.profile_onboarding_link()}
            </a>
          </p>
        )}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-6">
          <section aria-labelledby="details-title" className={`${card} flex flex-col gap-4 md:row-span-2`}>
            <h2 id="details-title" className="text-lead">
              {m.profile_details_title()}
            </h2>
            {/* Keyed by version and the health-data consent: after a conflict or a consent change the form shows the latest profile. */}
            {/* POST, and Save stays disabled until the page runs: personal fields never end up in a URL. */}
            <form
              key={`${profile.etag}-${healthData}`}
              method="post"
              className="flex flex-col gap-4"
              onSubmit={(event) => void save(event)}
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-1 xl:grid-cols-2">
                <Field
                  label={m.profile_display_name()}
                  name="displayName"
                  defaultValue={me.displayName ?? ''}
                  maxLength={100}
                />
                <Field label={m.profile_birth_date()} name="birthDate" type="date" defaultValue={me.birthDate ?? ''} />
                <Field
                  label={m.profile_sex()}
                  control={(id) => (
                    <select id={id} name="sex" defaultValue={me.sex ?? ''} className={selectControl}>
                      <option value="">{m.profile_sex_unset()}</option>
                      <option value="female">{m.profile_sex_female()}</option>
                      <option value="male">{m.profile_sex_male()}</option>
                    </select>
                  )}
                />
                <Field
                  label={m.profile_height()}
                  name="heightCm"
                  type="number"
                  inputMode="decimal"
                  min={50}
                  max={300}
                  step="any"
                  defaultValue={healthData ? (me.heightCm ?? '') : ''}
                  disabled={!healthData}
                  {...(healthData ? {} : { hint: m.onboarding_height_needs_consent() })}
                />
              </div>
              <GoalsField defaultGoals={me.goals} />
              <Field
                label={m.profile_locale()}
                control={(id) => (
                  <select id={id} name="locale" defaultValue={me.locale} className={selectControl}>
                    <option value="de">{m.language_name({}, { locale: 'de' })}</option>
                    <option value="en">{m.language_name({}, { locale: 'en' })}</option>
                  </select>
                )}
              />
              <details className="space-y-4">
                <summary className="cursor-pointer font-semibold">{m.profile_advanced()}</summary>
                <Field
                  label={m.profile_formula()}
                  hint={m.profile_formulahint()}
                  control={(id) => (
                    <select
                      id={id}
                      className={selectControl}
                      name="hrMaxFormula"
                      defaultValue={me.hrMaxFormula ?? 'nes'}
                    >
                      {formulaChoices.map(([key, name, equation]) => (
                        <option key={key} value={key}>
                          {name} · {equation.replace('A', m.profile_age())}
                          {hydrated && me.birthDate ? preview(key, me.birthDate, me.timeZone) : ''}
                        </option>
                      ))}
                      <option value="observed">{m.profile_observed()}</option>
                    </select>
                  )}
                />
                <Field
                  label={m.profile_load_model()}
                  hint={m.profile_load_model_hint()}
                  control={(id) => (
                    <select
                      id={id}
                      name="loadModel"
                      defaultValue={me.loadModel === 'tss' ? 'tss' : 'trimp'}
                      className={selectControl}
                    >
                      <option value="trimp">{m.profile_load_model_trimp()}</option>
                      <option value="tss">{m.profile_load_model_tss()}</option>
                    </select>
                  )}
                />
                <fieldset className="grid gap-3">
                  <legend className="font-semibold">{m.food_pref_title()}</legend>
                  <Field
                    label={m.food_pref_country()}
                    control={(id) => (
                      <select
                        id={id}
                        name="foodCountry"
                        className={selectControl}
                        defaultValue={me.foodSearch?.country ?? 'DACH'}
                      >
                        <option value="DACH">{m.food_pref_all()}</option>
                        <option value="DE">{m.food_pref_de()}</option>
                        <option value="AT">{m.food_pref_at()}</option>
                        <option value="CH">{m.food_pref_ch()}</option>
                      </select>
                    )}
                  />
                  <Field
                    label={m.food_pref_stores()}
                    control={(id) => (
                      <input
                        id={id}
                        name="retailers"
                        className={selectControl}
                        placeholder="ALDI, REWE"
                        aria-describedby="food-pref-help"
                        defaultValue={me.foodSearch?.retailers.join(', ') ?? ''}
                      />
                    )}
                  />
                  <p id="food-pref-help" className="text-sm text-muted">
                    {m.food_pref_hint()}
                  </p>
                </fieldset>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-1 xl:grid-cols-2">
                  <Field
                    label={m.settings_week()}
                    control={(id) => (
                      <select
                        id={id}
                        className={selectControl}
                        name="weekStart"
                        defaultValue={me.preferences?.weekStart ?? 1}
                      >
                        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
                          <option key={day} value={day}>
                            {new Intl.DateTimeFormat(getLocale(), { weekday: 'long', timeZone: 'UTC' }).format(
                              Date.UTC(2024, 0, day),
                            )}
                          </option>
                        ))}
                      </select>
                    )}
                  />
                  <Field
                    label={m.settings_units()}
                    control={(id) => (
                      <select
                        id={id}
                        className={selectControl}
                        name="units"
                        defaultValue={me.preferences?.units ?? 'metric'}
                      >
                        <option value="metric">{m.settings_metric()}</option>
                        <option value="imperial">{m.settings_imperial()}</option>
                      </select>
                    )}
                  />
                  <Field
                    label={m.settings_water()}
                    name="waterMl"
                    type="number"
                    min={0}
                    max={10000}
                    defaultValue={me.preferences?.waterMl ?? 0}
                  />
                  <div>
                    <p>
                      Apple Watch ·{' '}
                      {watch.data == null
                        ? m.settings_unknown()
                        : watch.data
                          ? m.settings_linked()
                          : m.settings_inactive()}
                    </p>
                    <strong>{m.settings_device()}</strong>
                    {me.appleStatus ? (
                      <>
                        <p>
                          Apple Health ·{' '}
                          {me.appleStatus.healthRequested ? m.settings_requested() : m.settings_inactive()}
                        </p>
                        <p>
                          WorkoutKit · {me.appleStatus.workoutEnabled ? m.settings_enabled() : m.settings_inactive()}
                        </p>
                      </>
                    ) : (
                      <p>{m.settings_unknown()}</p>
                    )}
                  </div>
                  <Field
                    label={m.profile_time_zone()}
                    control={(id) => (
                      <select id={id} name="timeZone" defaultValue={me.timeZone} className={selectControl} required>
                        {timeZones(me.timeZone, hydrated).map((zone) => (
                          <option key={zone} value={zone}>
                            {zone.replaceAll('_', ' ')}
                          </option>
                        ))}
                      </select>
                    )}
                  />
                </div>
              </details>
              {status === 'saved' && (
                <p role="status" className="text-success">
                  {m.profile_saved()}
                </p>
              )}
              {status !== undefined && status !== 'saved' && (
                <p role="alert" className="text-danger">
                  {message[status]()}
                </p>
              )}
              <button type="submit" className={`${primaryButton} self-start`} disabled={!hydrated || pending}>
                {m.profile_save()}
              </button>
            </form>
          </section>
          <DisplayAndPlan admin={me.role === 'admin'} />
          <Devices />
        </div>
        <section aria-labelledby="consent-title" className={`${card} flex flex-col gap-4`}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <h2 id="consent-title" className="text-lead">
              {m.consent_title()}
            </h2>
            <p className="text-small text-muted">{m.consent_note()}</p>
          </div>
          <p className="text-small text-muted">{m.consent_intro()}</p>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <ConsentCards consents={consents} purposes={['health_data', 'ai_nutrition', 'ai_coach']} userId={me.id} />
          </div>
        </section>
        <details className="space-y-4">
          <summary className="cursor-pointer font-semibold">
            {m.profile_advanced()} · {m.profile_load_model()} &amp; Hevy
          </summary>
          <HevySection key={`hevy-${me.id}`} userId={me.id} />
          <ThresholdsSection key={`thresholds-${me.id}-${healthData}`} userId={me.id} healthData={healthData} />
        </details>
        <PrivacyZonesSection key={`zones-${me.id}`} userId={me.id} />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-6">
          <DataExportSection key={`export-${me.id}`} userId={me.id} />
          {/* Keyed by account: a refetch that brings another account (another tab signed in) closes an open confirmation,
          so it can never delete the account that took over. */}
          <DeleteAccount key={me.id} userId={me.id} onDeleted={onDeleted} />
        </div>
      </div>
    </>
  );
}

const row = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-1';

/**
 * The design's "Profil & Darstellung" rows that aren't form fields: appearance, plan, the help and the in-app About, and
 * for an admin the link to the admin area (the page itself asks the API again).
 */
function DisplayAndPlan({ admin }: Readonly<{ admin: boolean }>) {
  return (
    <section aria-labelledby="display-title" className={`${card} flex flex-col gap-4`}>
      <h2 id="display-title" className="text-lead">
        {m.profile_display_title()}
      </h2>
      <dl className="flex flex-col gap-2">
        <div className={row}>
          <dt className="text-label font-semibold">{m.profile_appearance()}</dt>
          <dd className="text-body-md text-muted">{m.profile_appearance_value()}</dd>
        </div>
        <div className={row}>
          <dt className="text-label font-semibold">{m.profile_plan()}</dt>
          <dd className="text-body-md text-primary">{m.profile_plan_value()}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        <a href={helpUrl()} className="text-label font-semibold text-primary underline">
          {m.nav_help()}
        </a>
        <Link to="/about" className="text-label font-semibold text-primary underline">
          {m.nav_about()}
        </Link>
        {admin && (
          <Link to="/admin" className="text-label font-semibold text-primary underline">
            {m.admin_link()}
          </Link>
        )}
      </div>
    </section>
  );
}

/** The design's devices and AI quotas: neither exists yet, so the card says so instead of showing sample devices. */
function Devices() {
  return (
    <section aria-labelledby="devices-title" className={`${card} flex flex-col gap-4`}>
      <h2 id="devices-title" className="text-lead">
        {m.profile_devices_title()}
      </h2>
      <p className="text-body-md text-muted">{m.profile_devices_empty()}</p>
      <div className={`${row} border-t border-border pt-2`}>
        <span className="text-caption font-semibold text-muted">{m.profile_ai_quota()}</span>
        <span className="rounded-pill bg-surface-muted px-2 py-1 text-caption font-semibold text-muted">
          {m.today_soon()}
        </span>
      </div>
    </section>
  );
}

/** While an export is being built, its status is polled this often. */
const EXPORT_POLL_MS = 5_000;

/**
 * "Download my data" (task 0.13c): requests an export, shows its status (polled while pending) and, once ready, links
 * to `/data-export`, which streams the ZIP with this browser's session. Loaded in the browser only.
 */
function DataExportSection({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const queryKey = ['data-export', userId];
  const unavailable = (): DataExportResult => ({ ok: false, error: 'unavailable' });
  // A transient failure throws, so the query keeps the last known export (and its polling) and only marks an error.
  const { data, isError } = useQuery({
    queryKey,
    queryFn: async () => {
      const result = await getExportStatus({ data: { userId } }).catch(unavailable);
      if (!result.ok && result.error === 'unavailable') throw new Error('Export status unavailable');
      return result;
    },
    enabled: hydrated,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.ok === true && query.state.data.export.status === 'pending' ? EXPORT_POLL_MS : false,
  });
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  function settle(result: DataExportResult): boolean {
    if (!result.ok && result.error === 'signed_out') {
      window.location.assign('/sign-in?redirect=%2Fprofile');
      return false;
    }
    if (!result.ok && result.error === 'account_changed') {
      window.location.reload();
      return false;
    }
    return true;
  }

  async function request() {
    setPending(true);
    const result = await startExport({ data: { userId } }).catch(unavailable);
    setPending(false);
    if (!settle(result)) return;
    setFailed(!result.ok);
    if (result.ok) queryClient.setQueryData(queryKey, result);
  }

  // The status is passive: it never navigates. A signed-out session or another account in this browser shows no
  // status here; the profile itself (and a click on Request) handles those.
  const status = data?.ok === true ? data.export : undefined;
  const expiresAt = status?.expiresAt == null ? undefined : new Date(status.expiresAt);
  // Also offered when the status can't be loaded: the request answers with the current export either way.
  const canRequest = status === undefined ? isError : status.status !== 'pending' && status.status !== 'ready';
  const ready = status?.status === 'ready' && expiresAt !== undefined ? expiresAt : undefined;
  const notice =
    status?.status === 'pending' ? (
      <p role="status">{m.profile_export_pending()}</p>
    ) : ready === undefined ? null : (
      <p role="status" className="font-semibold text-primary">
        {m.profile_export_ready()}{' '}
        <time dateTime={ready.toISOString()}>
          {new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(ready)}
        </time>
      </p>
    );
  return (
    <section aria-labelledby="data-export-title" className={`${card} flex flex-col justify-between gap-4`}>
      <div className="flex flex-col gap-1">
        <h2 id="data-export-title" className="text-lead">
          {m.profile_export_title()}
        </h2>
        <p className="text-small text-muted">{m.profile_export_text()}</p>
      </div>
      {/* Only once there is something to show: while the status loads, the box stays out. */}
      {(notice !== null ||
        status?.status === 'failed' ||
        status?.status === 'expired' ||
        failed ||
        isError ||
        canRequest) && (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-3 text-small">
          {notice}
          {status?.status === 'failed' && <p className="text-danger">{m.profile_export_failed()}</p>}
          {status?.status === 'expired' && <p className="text-muted">{m.profile_export_expired()}</p>}
          {(failed || (isError && status === undefined)) && (
            <p role="alert" className="text-danger">
              {m.profile_export_error()}
            </p>
          )}
          {/* A document request: the server streams the file with the session cookie. */}
          {/* Bound to the account shown here: a stale tab never downloads another account's export. */}
          {ready !== undefined && (
            <a
              href={`/data-export?account=${encodeURIComponent(userId)}`}
              download
              className={`${primaryButton} self-start`}
            >
              {m.profile_export_download()}
            </a>
          )}
          {canRequest && (
            <button
              type="button"
              className={`${secondaryButton} self-start`}
              disabled={pending}
              onClick={() => void request()}
            >
              {status === undefined || status.status === 'none' ? m.profile_export_start() : m.profile_export_again()}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const dangerButton =
  'inline-flex min-h-11 items-center justify-center rounded-md bg-danger px-4 py-2 font-semibold text-surface disabled:cursor-not-allowed disabled:opacity-60';

/** Account deletion with a confirmation step. Afterwards the page only says that the account is gone. */
function DeleteAccount({ userId, onDeleted }: Readonly<{ userId: string; onDeleted: () => void }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');
  // Apple accounts (task 0.14): the server must hold an Apple token to revoke the authorization on deletion.
  const appleKey = ['apple-deletion-status', userId];
  const apple = useQuery({
    queryKey: appleKey,
    queryFn: () => getAppleDeletionStatus(),
    enabled: step !== 'idle',
    staleTime: 0,
    gcTime: 0,
  });
  // The final step waits for this attempt's answer, so an Apple account always sees the re-auth or the manual
  // instructions (appleDeletionGate).
  const { loading: appleLoading, reauth: appleReauth, unknown: appleUnknown } = appleDeletionGate(apple);

  /** Each confirmation asks again: an earlier answer is dropped, so it can't enable Delete while the new one runs. */
  function openConfirmation() {
    queryClient.removeQueries({ queryKey: appleKey });
    setStep('confirm');
  }

  async function confirm() {
    setStep('pending');
    const result = await deleteAccount({ data: { userId } }).catch((): AccountDeletionResult => ({
      ok: false,
      error: 'unavailable',
    }));
    if (!result.ok && result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    if (!result.ok) return setStep('failed');
    // Signed out: the header follows, and the profile isn't fetched again.
    queryClient.setQueryData(viewerQuery.queryKey, null);
    onDeleted();
  }

  return (
    <section
      aria-labelledby="delete-account-title"
      className={`${card} flex flex-col justify-between gap-4 border-danger`}
    >
      <div className="flex flex-col gap-1">
        <h2 id="delete-account-title" className="text-lead text-danger">
          {m.profile_delete_title()}
        </h2>
        <p className="text-small text-muted">{m.profile_delete_text()}</p>
      </div>
      {step === 'idle' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-caption font-semibold text-muted">{m.profile_delete_note()}</span>
          <button
            ref={deleteTrigger}
            type="button"
            className={dangerButton}
            disabled={!hydrated}
            onClick={openConfirmation}
          >
            {m.profile_delete_start()}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 border-t border-border pt-3 text-small">
          <p role="alert" className="font-semibold">
            {m.profile_delete_confirm_text()}
          </p>
          {appleReauth && <AppleReauth />}
          {appleUnknown && <p className="text-muted">{m.profile_delete_apple_unknown()}</p>}
          {step === 'failed' && <p className="text-danger">{m.profile_delete_error()}</p>}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              className={dangerButton}
              disabled={step === 'pending' || appleLoading}
              onClick={() => void confirm()}
            >
              {m.profile_delete_confirm()}
            </button>
            <button
              type="button"
              className={`${secondaryButton} min-h-11`}
              disabled={step === 'pending'}
              onClick={() => {
                flushSync(() => setStep('idle'));
                deleteTrigger.current?.focus();
              }}
            >
              {m.profile_delete_cancel()}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * The account signs in with Apple but the server has no Apple token to revoke: confirm with Apple first, which
 * hands the server one and comes back here. Deleting without it still works; then the user removes Enduva from
 * their Apple ID themselves, as the second paragraph says.
 */
function AppleReauth() {
  const [pending, setPending] = useState(false);
  async function start() {
    setPending(true);
    try {
      const { url } = await startAppleReauth();
      window.location.assign(url);
    } catch {
      setPending(false);
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <p>{m.profile_delete_apple_text()}</p>
      <button type="button" className={`${secondaryButton} self-start`} disabled={pending} onClick={() => void start()}>
        {m.profile_delete_apple_button()}
      </button>
      <p className="text-muted">{m.profile_delete_apple_manual()}</p>
    </div>
  );
}

const formulaChoices = [
  ['nes', 'Nes et al.', '211 − 0.64 × A'],
  ['tanaka', 'Tanaka, Monahan & Seals', '208 − 0.7 × A'],
  ['robergs', 'Robergs & Landwehr', '205.8 − 0.685 × A'],
  ['haskell', 'Haskell & Fox', '220 − A'],
  ['londeree', 'Londeree & Moeschberger', '206.3 − 0.711 × A'],
  ['miller', 'Miller et al.', '217 − 0.85 × A'],
  ['wohlfart', 'Wohlfart & Farazdaghi', '203.7 / (1 + exp(0.033 × (A − 104.3)))'],
] as const;
function preview(key: (typeof formulaChoices)[number][0], birthday: string, timeZone: string) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(new Date());
  const age = Number(today.slice(0, 4)) - Number(birthday.slice(0, 4)) - Number(today.slice(5) < birthday.slice(5));
  return ` · ${Math.round(predictedHrMax(age, key))} bpm`;
}
