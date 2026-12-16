import { Link } from '@tanstack/react-router';
import { helpUrl } from '../about/links';
import type { SignOut } from '../auth/useSignOut';
import { m } from '../paraglide/messages.js';
import { Avatar } from './AppNav';
import { BrandMark } from './BrandMark';
import { CaptureButton } from './CaptureButton';
import { LanguageSwitch } from './LanguageSwitch';
import { MobileNav } from './MobileNav';

const navLink = 'rounded-md px-3 py-2 font-semibold text-muted hover:bg-surface-muted hover:text-text';
const activeLink = { className: 'bg-surface-muted text-primary', 'aria-current': 'page' } as const;

/**
 * The top bar. Below `lg`, the Stitch "Web App (Mobile)" bar: menu button, mark, the "Log" button and the avatar (or
 * the sign-in link). From `lg` only signed out, with the navigation, the language and sign-in in one row; signed in,
 * the sidebar takes over there.
 */
export function AppHeader({
  viewer,
  signOut,
}: Readonly<{ viewer: { email: string } | null | undefined; signOut: SignOut }>) {
  return (
    <header className={`sticky top-0 z-20 border-b border-border bg-surface ${viewer ? 'lg:hidden' : ''}`}>
      <div className="mx-auto flex h-14 w-full max-w-[1240px] items-center gap-x-2 px-4 sm:px-6 lg:h-auto lg:min-h-16 lg:justify-between lg:gap-x-4 lg:py-2">
        <MobileNav viewer={viewer} signOut={signOut} />
        <Link
          to="/"
          className="flex min-h-11 items-center gap-2 font-headline text-lead font-bold"
          aria-label={m.home_link_label()}
        >
          <BrandMark className="size-7 lg:size-8" />
          <span aria-hidden="true">Enduva</span>
        </Link>
        <div className="ml-auto flex items-center gap-2 lg:hidden">
          {viewer ? (
            <>
              <CaptureButton compact />
              <Link
                to="/profile"
                className="flex size-11 items-center justify-center"
                aria-label={m.nav_account()}
                activeOptions={{ includeHash: false }}
              >
                <Avatar email={viewer.email} size="sm" />
              </Link>
            </>
          ) : (
            <Link to="/sign-in" className={`${navLink} block`}>
              {m.nav_sign_in()}
            </Link>
          )}
        </div>
        {!viewer && (
          <>
            <nav aria-label={m.nav_label()} className="hidden flex-1 lg:block">
              <ul className="flex gap-1">
                <li>
                  <Link to="/" activeOptions={{ exact: true }} className={navLink} activeProps={activeLink}>
                    {m.nav_home()}
                  </Link>
                </li>
                <li>
                  <Link to="/status" className={navLink} activeProps={activeLink}>
                    {m.nav_status()}
                  </Link>
                </li>
                <li>
                  <a href={helpUrl()} className={navLink}>
                    {m.nav_help()}
                  </a>
                </li>
                <li>
                  <Link to="/about" className={navLink} activeProps={activeLink}>
                    {m.nav_about()}
                  </Link>
                </li>
              </ul>
            </nav>
            <div className="hidden lg:block">
              <LanguageSwitch />
            </div>
            <nav aria-label={m.account_label()} className="hidden lg:block">
              <Link to="/sign-in" className={`${navLink} block`} activeProps={activeLink}>
                {m.nav_sign_in()}
              </Link>
            </nav>
          </>
        )}
      </div>
    </header>
  );
}
