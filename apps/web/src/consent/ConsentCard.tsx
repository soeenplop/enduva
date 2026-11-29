import type { Consent, ConsentPurpose } from '@enduva/api-client';
import type { consentVersions } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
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
  const [failed, setFailed] = useState(false);
  const text = texts[consent.purpose];
  const titleId = `consent-${consent.purpose}`;

  async function change(granted: boolean) {
    setPending(true);
    const result = await setConsent({ data: { userId, purpose: consent.purpose, granted } }).catch(
      (): ConsentResult => ({ ok: false, error: 'unavailable' }),
    );
    setPending(false);
    if (!result.ok && result.error === 'signed_out') return window.location.assign('/sign-in');
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    setFailed(!result.ok);
    if (result.ok)
      queryClient.setQueryData(consentsQuery.queryKey, (list) =>
        list?.map((item) => (item.purpose === consent.purpose ? result.consent : item)),
      );
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2 rounded-md border border-border p-4">
      <h3 id={titleId} className="font-bold">
        {text.title()}
      </h3>
      <p className="text-small">{text[consent.currentVersion as keyof typeof text]?.() ?? ''}</p>
      <p className="text-small text-muted">{consent.granted ? m.consent_granted() : m.consent_not_granted()}</p>
      {failed && (
        <p role="alert" className="text-danger">
          {m.consent_error()}
        </p>
      )}
      <button
        type="button"
        className={`${consent.granted ? secondaryButton : primaryButton} self-start`}
        disabled={!hydrated || pending}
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
