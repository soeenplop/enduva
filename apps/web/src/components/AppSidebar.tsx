import { Link } from '@tanstack/react-router';
import { m } from '../paraglide/messages.js';

const item =
  'block rounded-md border border-transparent px-3 py-2 font-semibold text-muted hover:bg-surface hover:text-text';
const active = { className: 'border-border! bg-surface text-primary', 'aria-current': 'page' } as const;

/**
 * The signed-in navigation, after the Stitch web dashboard: a `surfaceMuted` column from `lg`. Below it, the same
 * links are in the menu sheet (MobileNav). It lists only what exists: Today, the profile and its account sections (consent, data
 * export, account deletion). Endurance, strength, nutrition and the week join it with their features.
 */
export function AppSidebar() {
  const section = (hash: string, label: string) => (
    <li>
      <Link to="/profile" hash={hash} activeOptions={{ includeHash: true }} className={`${item} text-small`}>
        {label}
      </Link>
    </li>
  );
  return (
    <nav
      aria-label={m.app_nav_label()}
      className="hidden border-border bg-surface-muted px-6 py-6 lg:block lg:w-64 lg:shrink-0 lg:border-r"
    >
      <ul className="sticky top-24 flex flex-col gap-1">
        <li>
          <Link to="/" activeOptions={{ exact: true }} className={item} activeProps={active}>
            {m.nav_today()}
          </Link>
        </li>
        <li>
          <Link to="/profile" activeOptions={{ includeHash: false }} className={item} activeProps={active}>
            {m.nav_profile()}
          </Link>
        </li>
        <li>
          <ul className="ml-3 flex flex-col gap-1 border-l border-border pl-2">
            {section('consent-title', m.nav_consent())}
            {section('data-export-title', m.nav_data_export())}
            {section('delete-account-title', m.nav_delete_account())}
          </ul>
        </li>
      </ul>
    </nav>
  );
}
