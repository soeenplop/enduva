import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef } from 'react';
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
  mark_email_unread:
    'M140-160q-24 0-42-18t-18-42v-520q0-24 18-42t42-18h434q-3 15-4 30t1 30H145l335 218 151-98q10 9 21 16.67 11 7.68 23 13.33L480-462 140-685v465h680v-360q16.79-4.78 31.4-13.39Q866-602 880-613v393q0 24-18 42t-42 18H140Zm0-580v520-520Zm542 57.88q-32-32.12-32-78T682.12-838q32.12-32 78-32T838-837.88q32 32.12 32 78T837.88-682q-32.12 32-78 32T682-682.12Z',
  link_off:
    'm750-291-49-49q51-10 85-48t34-89q0-58-41-99t-99-41H525v-60h155q83 0 141.5 58.5T880-477q0 62-36 112t-94 74ZM594-447l-60-60h101v60h-41ZM814-56 63-807l43-43L857-99l-43 43ZM450-280H280q-83 0-141.5-58.5T80-480q0-72 44.5-127T238-676l56 56h-14q-58 0-99 41t-41 99q0 58 41 99t99 41h170v60ZM325-450v-60h79l60 60H325Z',
  alternate_email:
    'M480-80q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480v53q0 56-39.34 94.5Q801.31-294 744-294q-36.08 0-68.04-17.5Q644-329 627-361q-26 34-65.08 50.5Q522.83-294 480-294q-77.61 0-132.3-54Q293-402 293-480.01q0-78.02 54.5-133Q402-668 480-668t132.5 54.99Q667-558.02 667-480v53q0 30.61 22.5 51.81Q712-354 743.5-354t54-21.19Q820-396.39 820-427v-53q0-142.38-99-241.19T480-820q-142 0-241 99t-99 241q0 142 98.81 241 98.82 99 241.19 99h214v60H480Zm90-310.75q37-36.75 37-89.25 0-54-37.06-91t-90-37Q427-608 390-571t-37 91q0 52.5 37.06 89.25t90 36.75Q533-354 570-390.75Z',
  lock_clock:
    'M350-634h260v-93q0-57-37.5-95T480-860q-55 0-92.5 38T350-727v93ZM557-80H220q-23 0-41.5-18.5T160-140v-434q0-23 18.5-41.5T220-634h70v-93q0-81 55-137t135-56q80 0 135 56t55 137v93h70q23 0 41.5 18.5T800-574v87q-13-3-27-4t-33-1v-82H220v434h301q7 17 15 30.5T557-80Zm60-23q-57-57-57-136t57-136q57-57 136-57t136 57q57 57 57 136t-57 136q-57 57-136 57t-136-57Zm210-35 27-27-84-76v-124h-42v135.78L827-138ZM220-574v434-434Z',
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

const stateTones = {
  /** Waiting on the user: primary on a neutral chip. */
  pending: 'bg-surface-strong text-primary',
  /** Something to redo: amber, the design's `secondary-container` chip. */
  problem: 'bg-secondary/15 text-secondary',
  /** Not available yet: muted on a neutral chip. */
  closed: 'bg-surface-strong text-muted',
} as const;

/**
 * One outcome of an auth flow after "Web · Konto · Auth-Zustände": an icon chip, a heading (`headline-sm`), the
 * message and one action at the bottom. The message keeps its live-region role. `focus` moves focus to the heading
 * when the state replaces a form the user just sent, so keyboard and screen-reader users land on the result.
 */
export function AuthState({
  icon,
  tone,
  title,
  focus = false,
  children,
  action,
}: Readonly<{
  icon: keyof typeof authIcons;
  tone: keyof typeof stateTones;
  title: string;
  focus?: boolean;
  children: ReactNode;
  action: ReactNode;
}>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <>
      <div className="flex flex-col gap-4">
        <span className={`inline-flex size-10 items-center justify-center rounded-full ${stateTones[tone]}`}>
          <AuthIcon name={icon} />
        </span>
        <h1 id="auth-title" ref={heading} tabIndex={-1} className="text-lead outline-none">
          {title}
        </h1>
        {children}
      </div>
      {action}
    </>
  );
}

/** The state card's quiet way back (outline button), as in the design's "Zur Anmeldung". */
export const outlineAction =
  'inline-flex w-full items-center justify-center rounded-md border border-primary bg-surface px-4 py-2 text-label font-semibold text-primary hover:bg-surface-muted';
