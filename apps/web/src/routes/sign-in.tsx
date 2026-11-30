import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { type AuthError, sendMagicLink, signIn, startOAuthSignIn } from '../auth/functions';
import { authOptionsQuery } from '../auth/queries';
import { safeRedirect } from '../auth/redirect';
import {
  AuthDivider,
  AuthHeading,
  AuthIcon,
  AuthLayout,
  authControl,
  fullWidth,
  mutedButton,
} from '../components/AuthLayout';
import { Field, FormMessage, formText, primaryButton, secondaryButton, settle } from '../components/form';
import { Turnstile } from '../components/Turnstile';
import { m } from '../paraglide/messages.js';

export interface SignInSearch {
  /** A path on this app to return to (`safeRedirect`). */
  readonly redirect?: string;
  readonly error?: 'oauth';
}

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch => ({
    ...(search['redirect'] === undefined ? {} : { redirect: safeRedirect(search['redirect'], '/profile') }),
    ...(search['error'] === 'oauth' ? { error: 'oauth' } : {}),
  }),
  beforeLoad: ({ context, search }) => {
    if (context.viewer !== null) throw redirect({ href: search.redirect ?? '/profile' });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(authOptionsQuery),
  head: () => ({ meta: [{ title: `${m.sign_in_title()} · ${m.meta_title()}` }] }),
  component: SignInPage,
});

function SignInPage() {
  const search = Route.useSearch();
  const target = search.redirect ?? '/profile';
  const { data: options } = useSuspenseQuery(authOptionsQuery);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | 'oauth' | undefined>(search.error);
  const [linkSent, setLinkSent] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const magic = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('name') === 'magic';
    // The magic-link button skips the form's validation (no password needed), so the email is checked here.
    const emailInput = event.currentTarget.elements.namedItem('email') as HTMLInputElement;
    if (!emailInput.reportValidity() || token === null) return;
    const form = new FormData(event.currentTarget);
    const email = formText(form, 'email');
    setPending(true);
    setError(undefined);
    setLinkSent(false);
    const outcome = await settle(
      magic
        ? sendMagicLink({ data: { email, captchaToken: token } })
        : signIn({ data: { email, password: formText(form, 'password'), captchaToken: token } }),
    );
    if (outcome.ok && !magic) return window.location.assign(target);
    setPending(false);
    setResetKey((key) => key + 1);
    if (outcome.ok) setLinkSent(true);
    else setError(outcome.error);
  }

  async function oauth(provider: 'google' | 'apple') {
    setPending(true);
    try {
      const { url } = await startOAuthSignIn({ data: { provider, redirect: target } });
      window.location.assign(url);
    } catch {
      setPending(false);
      setError('unavailable');
    }
  }

  const providers = options.apple || options.google;
  return (
    <AuthLayout>
      <AuthHeading title={m.sign_in_heading()} lead={m.sign_in_lead()} />
      {providers && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {options.apple && (
              <button
                type="button"
                className={`${secondaryButton} ${fullWidth}`}
                disabled={pending}
                onClick={() => void oauth('apple')}
              >
                {m.sign_in_apple()}
              </button>
            )}
            {options.google && (
              <button
                type="button"
                className={`${secondaryButton} ${fullWidth}`}
                disabled={pending}
                onClick={() => void oauth('google')}
              >
                {m.sign_in_google()}
              </button>
            )}
          </div>
          <AuthDivider label={m.sign_in_divider()} />
        </>
      )}
      <form method="post" className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        <Field
          label={m.field_email()}
          name="email"
          type="email"
          autoComplete="email"
          required
          className={authControl}
        />
        <Field
          label={m.field_password()}
          name="password"
          type="password"
          autoComplete="current-password"
          maxLength={72}
          required
          className={authControl}
        />
        <Turnstile siteKey={options.turnstileSiteKey} resetKey={resetKey} onToken={setToken} />
        {(error !== undefined || linkSent) && <FormMessage error={error} notice={m.sign_in_magic_link_sent()} />}
        <div className="flex flex-col gap-2">
          <button
            type="submit"
            name="password"
            className={`${primaryButton} ${fullWidth}`}
            disabled={pending || token === null}
          >
            {m.sign_in_submit()}
          </button>
          <button
            type="submit"
            name="magic"
            formNoValidate
            className={`${mutedButton} ${fullWidth}`}
            disabled={pending || token === null}
          >
            <AuthIcon name="mail" />
            {m.sign_in_magic_link()}
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
