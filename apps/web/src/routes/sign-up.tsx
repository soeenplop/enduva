import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { type AuthError, signUp } from '../auth/functions';
import { authOptionsQuery } from '../auth/queries';
import { AuthHeading, AuthLayout, AuthState, authControl, fullWidth, outlineAction } from '../components/AuthLayout';
import { Field, FormMessage, formText, primaryButton, settle } from '../components/form';
import { Turnstile } from '../components/Turnstile';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/sign-up')({
  beforeLoad: ({ context }) => {
    if (context.viewer !== null) throw redirect({ href: '/profile' });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(authOptionsQuery),
  head: () => ({ meta: [{ title: `${m.sign_up_title()} · ${m.meta_title()}` }] }),
  component: SignUpPage,
});

function SignUpPage() {
  const { data: options } = useSuspenseQuery(authOptionsQuery);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<AuthError | undefined>();
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (token === null) return;
    setPending(true);
    setError(undefined);
    const outcome = await settle(
      signUp({
        data: { email: formText(form, 'email'), password: formText(form, 'password'), captchaToken: token },
      }),
    );
    setPending(false);
    setResetKey((key) => key + 1);
    if (outcome.ok) setDone(true);
    else setError(outcome.error);
  }

  return (
    <AuthLayout>
      {error === 'signup_closed' ? (
        <AuthState
          icon="lock_clock"
          tone="closed"
          title={m.sign_up_closed_title()}
          focus
          action={
            <Link to="/sign-in" className={outlineAction}>
              {m.auth_back_to_sign_in()}
            </Link>
          }
        >
          <p role="status" className="text-muted">
            {m.auth_error_signup_closed()}
          </p>
        </AuthState>
      ) : done ? (
        <AuthState
          icon="mark_email_unread"
          tone="pending"
          title={m.sign_up_pending_title()}
          focus
          action={
            <Link to="/sign-in" className={outlineAction}>
              {m.auth_back_to_sign_in()}
            </Link>
          }
        >
          <p role="status" className="text-muted">
            {m.sign_up_check_inbox()}
          </p>
        </AuthState>
      ) : (
        <>
          <AuthHeading title={m.sign_up_title()} lead={m.sign_up_lead()} />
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
              hint={m.field_password_hint()}
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
              className={authControl}
            />
            <Turnstile siteKey={options.turnstileSiteKey} resetKey={resetKey} onToken={setToken} />
            {error !== undefined && <FormMessage error={error} />}
            <button type="submit" className={`${primaryButton} ${fullWidth}`} disabled={pending || token === null}>
              {m.sign_up_submit()}
            </button>
          </form>
        </>
      )}
    </AuthLayout>
  );
}
