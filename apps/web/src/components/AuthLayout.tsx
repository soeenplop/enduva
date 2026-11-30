import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { m } from '../paraglide/messages.js';

/**
 * The account screens after the Stitch design "Web · Konto · Anmeldung & Registrierung": a sign-in/sign-up switch
 * above one centred Fjord card (`surface`, 1 px outline, 12 px radius, 32 px padding from `sm`).
 */
export function AuthLayout({ switcher = true, children }: Readonly<{ switcher?: boolean; children: ReactNode }>) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 sm:gap-6">
      {switcher && <AuthSwitch />}
      <section
        aria-labelledby="auth-title"
        className="flex flex-col gap-6 rounded-lg border border-border bg-surface p-4 sm:p-8"
      >
        {children}
      </section>
    </div>
  );
}

const switchLink =
  'rounded-sm border border-transparent px-4 py-1 text-caption font-semibold text-muted hover:text-text aria-[current=page]:border-border aria-[current=page]:bg-surface aria-[current=page]:text-text';

/** Sign in | Sign up, as links: each is its own route. The current one carries `aria-current`. */
function AuthSwitch() {
  return (
    <nav aria-label={m.auth_switch_label()} className="self-end">
      <ul className="flex gap-1 rounded-md border border-border bg-surface-strong p-1">
        <li>
          <Link to="/sign-in" activeOptions={{ includeSearch: false }} className={`${switchLink} block`}>
            {m.auth_switch_sign_in()}
          </Link>
        </li>
        <li>
          <Link to="/sign-up" activeOptions={{ includeSearch: false }} className={`${switchLink} block`}>
            {m.auth_switch_sign_up()}
          </Link>
        </li>
      </ul>
    </nav>
  );
}

/** The card's heading and lead line (`headline-md`, `body-md` muted). */
export function AuthHeading({ title, lead }: Readonly<{ title: string; lead?: string }>) {
  return (
    <div className="flex flex-col gap-1">
      <h1 id="auth-title" tabIndex={-1} className="text-title">
        {title}
      </h1>
      {lead !== undefined && <p className="text-muted">{lead}</p>}
    </div>
  );
}

/** A rule with a label between the provider buttons and the email form. */
export function AuthDivider({ label }: Readonly<{ label: string }>) {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <span className="text-caption font-semibold text-muted">{label}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The auth controls' full-width variants (label-lg, 8 px radius) of the shared buttons. */
export const fullWidth = 'w-full gap-1 text-label';
/** The quieter secondary button on `surface-muted` (the design's magic-link button). */
export const mutedButton =
  'inline-flex items-center justify-center rounded-md border border-border bg-surface-muted px-4 py-2 font-semibold hover:bg-surface-strong disabled:cursor-not-allowed disabled:opacity-60';
/** Inputs on the auth card sit on `background`, one step below the card. */
export const authControl = 'h-11 min-w-0 rounded-md border border-border bg-background px-4';

/**
 * Material Symbols Outlined, weight 400 (`@material-symbols/svg-400` 0.49.0, Apache License 2.0; notice in
 * public/licenses/, as components/icons.tsx). Decorative: the text next to an icon carries the meaning.
 */
const authIcons = {
  mail: 'M140-160q-24 0-42-18t-18-42v-520q0-24 18-42t42-18h680q24 0 42 18t18 42v520q0 24-18 42t-42 18H140Zm340-302L140-685v465h680v-465L480-462Zm0-60 336-218H145l335 218ZM140-685v-55 520-465Z',
} as const;

export function AuthIcon({ name, size = 20 }: Readonly<{ name: keyof typeof authIcons; size?: number }>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 -960 960 960"
      aria-hidden="true"
      focusable="false"
      className="shrink-0 fill-current"
    >
      <path d={authIcons[name]} />
    </svg>
  );
}
