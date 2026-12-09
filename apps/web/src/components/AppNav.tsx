import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { Icon, type IconName } from './icons';

/** The public site (apps/landing/site.mjs → `siteOrigin`), which hosts the legal and data-sources pages. */
const siteOrigin = 'https://enduva.de';

/** The landing site's data-sources page (task G1.2) in the current language: the in-app "About". */
export const dataSourcesUrl = () => `${siteOrigin}/${getLocale()}/data-sources/`;

/** A navigation row of the Stitch web shell (sidebar and phone menu): `label-lg`, icon, 8 px radius. */
export const navItem =
  'flex min-h-11 items-center gap-2 rounded-md border border-transparent px-4 py-2 text-label leading-5 font-semibold text-muted hover:bg-surface-strong hover:text-text';
/** The current page: a `surface` tile with an outline, primary text and the filled icon. */
export const navActive = {
  className: 'border-border! bg-surface! text-primary!',
  'aria-current': 'page',
} as const;
/** A smaller row in the shell's footer (status, about, sign-out). */
export const footerItem =
  'flex min-h-11 w-full items-center gap-2 rounded-md px-4 py-1 text-caption font-semibold text-muted hover:bg-surface-strong hover:text-text disabled:cursor-not-allowed disabled:opacity-60';

/** The user's initial in a `primaryContainer` circle; no profile photos exist. */
export function Avatar({ email, size }: Readonly<{ email: string; size: 'sm' | 'md' }>) {
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-pill bg-primary-container font-headline font-bold text-on-primary-container uppercase ${size === 'sm' ? 'size-8 text-small' : 'size-10 text-body'}`}
    >
      {email.charAt(0) || '?'}
    </span>
  );
}

function NavLink({
  to,
  icon,
  label,
}: Readonly<{
  to: '/' | '/endurance' | '/strength' | '/nutrition' | '/analysis' | '/profile';
  icon: IconName;
  label: string;
}>) {
  return (
    <li>
      <Link
        to={to}
        activeOptions={{ exact: to === '/', includeHash: false }}
        className={navItem}
        activeProps={navActive}
      >
        {({ isActive }) => (
          <>
            <Icon name={icon} filled={isActive} />
            {label}
          </>
        )}
      </Link>
    </li>
  );
}

/** A section of the design whose feature doesn't exist yet: shown, but not a link, and marked as coming. */
function Soon({ icon, label }: Readonly<{ icon: IconName; label: string }>) {
  return (
    <li className={`${navItem} hover:bg-transparent hover:text-muted`}>
      <Icon name={icon} />
      {label}
      <span className="ml-auto rounded-pill bg-surface-strong px-2 text-caption leading-5 font-semibold">
        {m.nav_soon()}
      </span>
    </li>
  );
}

/**
 * The signed-in sections after the Stitch web app: Today, the four training pillars (marked as coming until their
 * features ship; Endurance has its activities, Strength its exercises, Nutrition its food search) and the account page.
 */
export function AppNavItems() {
  return (
    <>
      <NavLink to="/" icon="today" label={m.nav_today()} />
      <NavLink to="/endurance" icon="directionsRun" label={m.nav_endurance()} />
      <NavLink to="/strength" icon="fitnessCenter" label={m.nav_strength()} />
      <NavLink to="/nutrition" icon="restaurant" label={m.nav_nutrition()} />
      <NavLink to="/analysis" icon="description" label={m.nav_analysis()} />
      <Soon icon="calendarMonth" label={m.nav_week()} />
      <NavLink to="/profile" icon="settings" label={m.nav_account()} />
    </>
  );
}

/** The account at the foot of the shell: the initial, the email and the plan (everyone is on the free beta). */
export function AccountSummary({ email }: Readonly<{ email: string }>) {
  return (
    <div className="flex items-center gap-2">
      <Avatar email={email} size="md" />
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-label leading-5 font-semibold" title={email}>
          {email}
        </span>
        <span className="text-small text-muted">{m.account_plan()}</span>
      </div>
    </div>
  );
}

/** The service status and the in-app "About" (the data sources and their licences, on the public site). */
export function InfoLinks() {
  return (
    <>
      <li>
        <Link to="/status" className={footerItem} activeProps={navActive}>
          <Icon name="status" size={18} />
          {m.nav_status()}
        </Link>
      </li>
      <li>
        <a href={dataSourcesUrl()} className={footerItem}>
          <Icon name="info" size={18} />
          {m.nav_about()}
        </a>
      </li>
    </>
  );
}
