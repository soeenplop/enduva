import type { MeUpdate } from '@enduva/api-client';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import {
  card,
  Field,
  formText,
  pageLead,
  pageTitle,
  primaryButton,
  secondaryButton,
  selectControl,
  useHydrated,
} from '../components/form';
import { ConsentCards } from '../consent/ConsentCard';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type Profile, type ProfileSave, updateProfile } from '../profile/functions';
import { formGoals, GoalsField } from '../profile/GoalsField';
import { profileQuery } from '../profile/queries';

/**
 * Onboarding (task 0.13a): the health-data consent, body data and goals, then the optional AI consents. Each consent
 * is its own decision with its own button; nothing is required, and "Skip for now" only marks onboarding as done.
 * Either way the language the user is onboarding in becomes the profile's (#143): until then it is only the default.
 * Once done, the page sends the user to the profile, where everything stays editable.
 */
export const Route = createFileRoute('/onboarding')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  loader: async ({ context, location }) => {
    const profile = await context.queryClient.fetchQuery({ ...profileQuery, staleTime: 0 });
    // The consents of the account the profile belongs to; another tab may have switched accounts in between.
    const consents =
      profile === null ? null : await context.queryClient.fetchQuery({ ...consentsQuery(profile.me.id), staleTime: 0 });
    if (consents === 'account_changed') throw redirect({ href: location.href });
    if (profile === null || consents === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    if (profile.me.onboardingCompletedAt !== null) throw redirect({ to: '/profile' });
  },
  head: () => ({ meta: [{ title: `${m.onboarding_title()} · ${m.meta_title()}` }] }),
  component: OnboardingPage,
});

/** The filled-in fields, with `onboardingCompleted`. */
function answers(form: FormData): MeUpdate {
  const text = (name: string) => formText(form, name).trim();
  const height = text('heightCm');
  return {
    ...(text('birthDate') === '' ? {} : { birthDate: text('birthDate') }),
    ...(text('sex') === '' ? {} : { sex: text('sex') as NonNullable<MeUpdate['sex']> }),
    ...(height === '' ? {} : { heightCm: Number(height) }),
    goals: formGoals(form),
    onboardingCompleted: true,
  };
}

function OnboardingPage() {
  const profile = useSuspenseQuery(profileQuery).data as Profile;
  const consentList = useSuspenseQuery(consentsQuery(profile.me.id)).data;
  const consents = Array.isArray(consentList) ? consentList : [];
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ProfileSave & { ok: false }>();
  const healthData = consents.find((consent) => consent.purpose === 'health_data')?.granted === true;

  async function save(patch: MeUpdate) {
    setPending(true);
    const data = { userId: profile.me.id, etag: profile.etag, patch: { ...patch, locale: getLocale() } };
    const saved = await updateProfile({ data }).catch((): ProfileSave => ({ ok: false, error: 'unavailable' }));
    if (saved.ok) return window.location.assign('/profile');
    if (saved.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fonboarding');
    if (saved.error === 'account_changed' || saved.error === 'conflict') return window.location.reload();
    setPending(false);
    setError(saved);
  }

  function finish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(answers(new FormData(event.currentTarget)));
  }

  const { me } = profile;
  return (
    <section aria-labelledby="onboarding-title" className="flex max-w-xl flex-col gap-4 lg:gap-6">
      <h1 id="onboarding-title" className={`${pageTitle}`}>
        {m.onboarding_title()}
      </h1>
      <p className={pageLead}>{m.onboarding_intro()}</p>

      <h2 className="text-lead font-bold">{m.onboarding_step_health()}</h2>
      <ConsentCards consents={consents} purposes={['health_data']} userId={me.id} />

      <h2 className="text-lead font-bold">{m.onboarding_step_body()}</h2>
      <form id="onboarding-form" method="post" className={`${card} flex flex-col gap-4`} onSubmit={finish}>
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
          key={`height-${healthData}`}
          defaultValue={healthData ? (me.heightCm ?? '') : ''}
          disabled={!healthData}
          {...(healthData ? {} : { hint: m.onboarding_height_needs_consent() })}
        />
        <GoalsField defaultGoals={me.goals} />
      </form>

      <h2 className="text-lead font-bold">{m.onboarding_step_ai()}</h2>
      <ConsentCards consents={consents} purposes={['ai_nutrition', 'ai_coach']} userId={me.id} />

      {error !== undefined && (
        <p role="alert" className="text-danger">
          {error.error === 'consent_required'
            ? m.profile_error_consent()
            : error.error === 'invalid'
              ? m.profile_error_invalid()
              : m.profile_error_unavailable()}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="submit" form="onboarding-form" className={primaryButton} disabled={!hydrated || pending}>
          {m.onboarding_finish()}
        </button>
        <button
          type="button"
          className={secondaryButton}
          disabled={!hydrated || pending}
          onClick={() => void save({ onboardingCompleted: true })}
        >
          {m.onboarding_skip()}
        </button>
      </div>
    </section>
  );
}
