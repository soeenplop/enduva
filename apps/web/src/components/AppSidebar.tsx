import { Link } from '@tanstack/react-router';
import type { SignOut } from '../auth/useSignOut';
import { m } from '../paraglide/messages.js';
import { AccountSummary, AppNavItems, footerItem, InfoLinks } from './AppNav';
import { BrandMark } from './BrandMark';
import { Icon } from './icons';

/**
 * The signed-in shell from `lg`, after the Stitch "Enduva Nordic — Web App" screen: a full-height 256 px
 * `surfaceMuted` column with the mark and the sections at the top and the account at the bottom. It replaces the top
 * bar there; below `lg` the top bar and its menu sheet (MobileNav) carry the same links.
 */
export function AppSidebar({ email, signOut }: Readonly<{ email: string; signOut: SignOut }>) {
  return (
    <aside className="hidden shrink-0 border-r border-border bg-surface-muted lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-64 lg:flex-col lg:justify-between lg:gap-8 lg:overflow-y-auto lg:p-6">
      <div className="flex flex-col gap-8">
        <Link
          to="/"
          className="flex min-h-11 items-center gap-2 self-start font-headline text-lead font-bold"
          aria-label={m.home_link_label()}
        >
          <BrandMark />
          <span aria-hidden="true">Enduva</span>
        </Link>
        <nav aria-label={m.app_nav_label()}>
          <ul className="flex flex-col gap-1">
            <AppNavItems />
          </ul>
        </nav>
      </div>
      <div className="flex flex-col gap-3 border-t border-border pt-4">
        <AccountSummary email={email} />
        <ul className="flex flex-col">
          <InfoLinks />
          <li>
            <button type="button" className={footerItem} disabled={signOut.pending} onClick={signOut.start}>
              <Icon name="logout" size={18} />
              {m.sign_out()}
            </button>
          </li>
        </ul>
      </div>
    </aside>
  );
}
