import { type InputHTMLAttributes, type ReactNode, useId, useSyncExternalStore } from 'react';
import type { AuthError, AuthOutcome } from '../auth/functions';
import { m } from '../paraglide/messages.js';

export const primaryButton =
  'inline-flex items-center justify-center rounded-pill bg-primary px-4 py-2 font-semibold text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:cursor-not-allowed disabled:opacity-60';
export const secondaryButton =
  'inline-flex items-center justify-center rounded-pill border border-border bg-surface px-4 py-2 font-semibold hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-60';

/** A Fjord card: `surface`, a 1 px outline and a soft shadow; 16 px padding on phones. */
export const card = 'fjord-card rounded-lg border border-border bg-surface p-4 sm:p-6';
/** A page's `h1`: `headline-lg-mobile` (24/30 bold) below `lg`, `headline-lg` from it. */
export const pageTitle = 'text-heading font-extrabold max-lg:text-title max-lg:leading-[1.875rem] max-lg:font-bold';
/** The muted line under a page's `h1`: `body-sm` below `lg`, body text from it. */
export const pageLead = 'text-muted max-lg:text-small';
/** A section eyebrow above a card title (`label-sm`, capitals). */
export const eyebrow = 'text-caption font-semibold tracking-wide uppercase';

/** Shared look of inputs and selects: one fixed height, so Safari's native select doesn't come out shorter. */
export const controlClass = 'h-11 min-w-0 rounded-md border border-border bg-surface px-3';
/** A select drawn like an input, with our own chevron instead of the platform's (styles.css). */
export const selectControl = `${controlClass} select-chevron appearance-none pr-9`;

/** A labelled input; `control` renders another control (a select) with the label's `id`. */
type FieldProps = Readonly<{ label: string; hint?: string; control?: (id: string) => ReactNode }> &
  InputHTMLAttributes<HTMLInputElement>;

export function Field({ label, hint, control, ...input }: FieldProps) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-small font-semibold">
        {label}
      </label>
      {control?.(id) ?? (
        <input
          id={id}
          aria-describedby={hint === undefined ? undefined : `${id}-hint`}
          className={controlClass}
          {...input}
        />
      )}
      {hint !== undefined && (
        <p id={`${id}-hint`} className="text-small text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

const authErrors: Record<AuthError | 'oauth', () => string> = {
  invalid_credentials: () => m.auth_error_invalid_credentials(),
  captcha: () => m.auth_error_captcha(),
  weak_password: () => m.auth_error_weak_password(),
  rate_limited: () => m.auth_error_rate_limited(),
  link_invalid: () => m.auth_error_link_invalid(),
  signup_closed: () => m.auth_error_signup_closed(),
  unavailable: () => m.auth_error_unavailable(),
  oauth: () => m.auth_error_oauth(),
};

/** A form's outcome, announced to screen readers: an error (alert) or a notice (status). */
export function FormMessage({ error, notice }: Readonly<{ error?: AuthError | 'oauth' | undefined; notice?: string }>) {
  if (error !== undefined)
    return (
      <p role="alert" className="text-danger">
        {authErrors[error]()}
      </p>
    );
  return (
    <p role="status" className="text-success">
      {notice}
    </p>
  );
}

/** A server function call that failed outright (network, refused input) counts as `unavailable`. */
export const settle = (call: Promise<AuthOutcome>): Promise<AuthOutcome> =>
  call.catch(() => ({ ok: false, error: 'unavailable' }) as const);

/** A text field's value from form data ('' when missing or a file). */
export function formText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const noSubscription = () => () => {};

/**
 * False in the server render and until hydration, then true. Forms keep their submit button disabled until then, so
 * a native submit never happens before their handler exists.
 */
export const useHydrated = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
