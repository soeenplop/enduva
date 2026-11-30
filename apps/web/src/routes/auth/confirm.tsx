import { createFileRoute, Link, useRouter } from '@tanstack/react-router';
import { type FormEvent, useEffect, useState } from 'react';
import { type ConfirmOutcome, confirmEmail } from '../../auth/functions';
import { AuthHeading, AuthLayout, AuthState, authControl, fullWidth, outlineAction } from '../../components/AuthLayout';
import { Field, FormMessage, formText, primaryButton, useHydrated } from '../../components/form';
import { m } from '../../paraglide/messages.js';

/**
 * The confirmation and magic-link mails link here (supabase/templates). Opening the page spends nothing: the form
 * posts the token hash with the address the user types, and the server keeps the session only if the link belongs
 * to that address (a scanner can't spend the link, someone else's link can't switch accounts). The token leaves the
 * address bar as soon as the page runs, and no Referer carries it anywhere.
 */
export const Route = createFileRoute('/auth/confirm')({
  validateSearch: (search: Record<string, unknown>): { token_hash?: string } =>
    typeof search['token_hash'] === 'string' ? { token_hash: search['token_hash'] } : {},
  headers: () => ({ 'Referrer-Policy': 'no-referrer' }),
  head: () => ({ meta: [{ title: `${m.confirm_title()} · ${m.meta_title()}` }] }),
  component: ConfirmPage,
});

type ConfirmError = Extract<ConfirmOutcome, { ok: false }>['error'];

function ConfirmPage() {
  const router = useRouter();
  const search = Route.useSearch();
  // Kept from the first render: the URL is cleaned right after.
  const [tokenHash] = useState(search.token_hash);
  const ready = useHydrated();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<ConfirmOutcome | undefined>(
    tokenHash === undefined ? { ok: false, error: 'link_invalid' } : undefined,
  );

  useEffect(() => {
    if (search.token_hash !== undefined) void router.navigate({ to: '/auth/confirm', search: {}, replace: true });
  }, [router, search.token_hash]);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (tokenHash === undefined) return;
    setPending(true);
    const email = formText(new FormData(event.currentTarget), 'email');
    const result = await confirmEmail({ data: { tokenHash, email } }).catch((): ConfirmOutcome => ({
      ok: false,
      error: 'unavailable',
    }));
    // A new account starts with onboarding, which sends an onboarded one on to the profile.
    if (result.ok) return window.location.assign('/onboarding');
    setPending(false);
    setOutcome(result);
  }

  if (outcome !== undefined && !outcome.ok)
    return <ConfirmFailed error={outcome.error} focus={tokenHash !== undefined} />;
  return (
    <AuthLayout switcher={false}>
      <AuthHeading title={m.confirm_title()} lead={m.confirm_body()} />
      {/* POST and disabled until the page runs: a native submit never sends the address in a URL. */}
      <form method="post" className="flex flex-col gap-4" onSubmit={(event) => void confirm(event)}>
        <Field
          label={m.field_email()}
          name="email"
          type="email"
          autoComplete="email"
          required
          className={authControl}
        />
        <button type="submit" className={`${primaryButton} ${fullWidth}`} disabled={!ready || pending}>
          {m.confirm_submit()}
        </button>
      </form>
    </AuthLayout>
  );
}

/**
 * A link that didn't sign the user in, after the design's "link expired" state. `link_invalid` (used, expired or never
 * issued) and `email_mismatch` (the link is spent) both need a new link from the sign-in page. Any other error (an
 * outage, the rate limit) gets the same way back, with its own message.
 */
function ConfirmFailed({ error, focus }: Readonly<{ error: ConfirmError; focus: boolean }>) {
  const fresh = error === 'link_invalid' || error === 'email_mismatch';
  return (
    <AuthLayout switcher={false}>
      <AuthState
        icon={error === 'email_mismatch' ? 'alternate_email' : 'link_off'}
        tone="problem"
        title={
          error === 'link_invalid'
            ? m.confirm_link_invalid_title()
            : error === 'email_mismatch'
              ? m.confirm_mismatch_title()
              : m.confirm_failed_title()
        }
        focus={focus}
        action={
          <Link to="/sign-in" className={fresh ? `${primaryButton} ${fullWidth}` : outlineAction}>
            {fresh ? m.confirm_request_new_link() : m.auth_back_to_sign_in()}
          </Link>
        }
      >
        {fresh ? (
          <p role="alert" className="text-muted">
            {error === 'email_mismatch' ? m.auth_error_email_mismatch() : m.auth_error_link_invalid()}
          </p>
        ) : (
          <FormMessage error={error} />
        )}
      </AuthState>
    </AuthLayout>
  );
}
