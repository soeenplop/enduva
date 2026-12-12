import type { Consent, ConsentPurpose } from '@enduva/api-client';
import type { consentVersions } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { profileQuery } from '../profile/queries';
import { type ConsentResult, setConsent } from './functions';
import { consentsQuery } from './queries';

/**
 * The consent texts by purpose and text version. DRAFT texts pending owner approval (legal texts are owner-only). A
 * new wording gets new message keys and a new version in `consentVersions` (@enduva/contracts); this map then fails
 * to type-check until the text for the new version is added.
 */
const texts: { [P in ConsentPurpose]: { title: () => string } & Record<(typeof consentVersions)[P], () => string> } = {
  health_data: { title: m.consent_health_data_title, '2026-11-draft': m.consent_health_data_text_2026_11_draft },
  ai_nutrition: { title: m.consent_ai_nutrition_title, '2026-11-draft': m.consent_ai_nutrition_text_2026_11_draft },
  ai_coach: { title: m.consent_ai_coach_title, '2026-11-draft': m.consent_ai_coach_text_2026_11_draft },
};

/**
 * One consent purpose: its current text, its state and one button to give or withdraw it. Each purpose is its own
 * card and its own request, so decisions are never bundled.
 */
export function ConsentCard({ consent, userId }: Readonly<{ consent: Consent; userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<'outdated' | 'unavailable'>();
  const text = texts[consent.purpose];
  const titleId = `consent-${consent.purpose}`;
  // The version the server asks for, and its wording if this build has it. A grant names exactly this version, so
  // the record matches what the user read; without the wording there is nothing to agree to.
  const version = consent.currentVersion;
  const wording = Object.hasOwn(text, version) ? text[version as keyof typeof text] : undefined;
  const { queryKey } = consentsQuery(userId);
  // The day of the record, in UTC: the same on the server and in the browser.
  const grantedAt =
    consent.grantedAt === null
      ? undefined
      : new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeZone: 'UTC' }).format(
          new Date(consent.grantedAt),
        );

  async function change(granted: boolean) {
    if (granted && wording === undefined) return;
    setPending(true);
    const purpose = consent.purpose;
    const data = granted
      ? { userId, purpose, granted: true as const, consentVersion: version }
      : { userId, purpose, granted: false as const };
    const result = await setConsent({ data }).catch((): ConsentResult => ({ ok: false, error: 'unavailable' }));
    setPending(false);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in');
      if (result.error === 'account_changed') return window.location.reload();
      setFailed(result.error);
      // A newer text is current: load it, so the card shows (or can't offer) the wording a grant needs.
      if (result.error === 'outdated') void queryClient.invalidateQueries({ queryKey });
      return;
    }
    setFailed(undefined);
    // Into this account's list only: the answer belongs to `userId`, whatever the tab shows by now.
    queryClient.setQueryData(queryKey, (list) =>
      Array.isArray(list) ? list.map((item) => (item.purpose === purpose ? result.consent : item)) : list,
    );
    // Without this consent the API hides body data such as the height (#516): a withdrawal hides it at once, and the
    // profile of this account is read again (with the ETag that goes with what it shows).
    if (purpose === 'health_data') {
      if (!granted)
        queryClient.setQueryData(profileQuery.queryKey, (profile) =>
          profile?.me.id === userId ? { ...profile, me: { ...profile.me, heightCm: null } } : profile,
        );
      void queryClient.invalidateQueries({ queryKey: profileQuery.queryKey });
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted p-4"
    >
      <h3 id={titleId} className="font-body text-label">
        {text.title()}
      </h3>
      {wording === undefined ? (
        <p className="text-small text-danger">{m.consent_outdated()}</p>
      ) : (
        <p className="text-small">{wording()}</p>
      )}
      {/* Its own element: "Given" / "Not given" alone, with the date beside it. */}
      <p className="flex flex-wrap gap-x-2 text-small text-muted">
        <span>{consent.granted ? m.consent_granted() : m.consent_not_granted()}</span>
        {consent.granted && grantedAt !== undefined && (
          <time dateTime={consent.grantedAt ?? undefined}>{m.consent_granted_on({ date: grantedAt })}</time>
        )}
      </p>
      {failed !== undefined && (
        <p role="alert" className="text-danger">
          {failed === 'outdated' ? m.consent_outdated() : m.consent_error()}
        </p>
      )}
      <button
        type="button"
        className={`${consent.granted ? `${secondaryButton} text-secondary` : primaryButton} mt-auto self-start`}
        disabled={!hydrated || pending || (!consent.granted && wording === undefined)}
        onClick={() => void change(!consent.granted)}
      >
        {consent.granted ? m.consent_withdraw() : m.consent_grant()}
      </button>
    </section>
  );
}

/** The cards for `purposes`, in that order. */
export function ConsentCards({
  consents,
  purposes,
  userId,
}: Readonly<{ consents: readonly Consent[]; purposes: readonly ConsentPurpose[]; userId: string }>) {
  return purposes.map((purpose) => {
    const consent = consents.find((item) => item.purpose === purpose);
    return consent === undefined ? null : <ConsentCard key={purpose} consent={consent} userId={userId} />;
  });
}
