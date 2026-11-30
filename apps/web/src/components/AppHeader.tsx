import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { signOut } from '../auth/functions';
import { viewerQuery } from '../auth/queries';
import { m } from '../paraglide/messages.js';
import { BrandMark } from './BrandMark';
import { LanguageSwitch } from './LanguageSwitch';
import { Avatar, MobileNav } from './MobileNav';

const navLink = 'rounded-md px-3 py-2 font-semibold text-muted hover:bg-surface-muted hover:text-text';

export function AppHeader() {
  const { data: viewer } = useQuery(viewerQuery);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  /**
   * Navigates only on an answer from the server, with a full page load so nothing of the user stays in the query
   * cache: home, with a notice if only this device is signed out. A request that
   * never got an answer changed nothing, so the user stays here, is told, and can try again.
   */
  async function signOutAndReload() {
    setSigningOut(true);
    setSignOutFailed(false);
    try {
      const { revoked } = await signOut();
      window.location.assign(revoked ? '/' : '/?signedOut=local');
    } catch {
      setSigningOut(false);
      setSignOutFailed(true);
    }
  }

  return (
    <>
      {/* Phones and tablets (below `lg`): one 56 px row with the menu button, the mark and the avatar or sign-in link;
          everything else is in the menu sheet (MobileNav). From `lg`: the full 64 px row. */}
      <header className="sticky top-0 z-20 border-b border-border bg-surface">
        <div className="mx-auto flex h-14 w-full max-w-[1240px] items-center gap-x-2 px-4 sm:px-6 lg:h-auto lg:min-h-16 lg:justify-between lg:gap-x-4 lg:py-2">
          <MobileNav
            viewer={viewer}
            signingOut={signingOut}
            signOutFailed={signOutFailed}
            onSignOut={() => void signOutAndReload()}
          />
          <Link
            to="/"
            className="flex min-h-11 items-center gap-2 font-headline text-lead font-bold"
            aria-label={m.home_link_label()}
          >
            <BrandMark className="size-7 lg:size-8" />
            <span aria-hidden="true">Enduva</span>
          </Link>
          <div className="ml-auto lg:hidden">
            {viewer ? (
              <Link
                to="/profile"
                className="flex size-11 items-center justify-center"
                aria-label={m.nav_profile()}
                activeOptions={{ includeHash: false }}
              >
                <Avatar email={viewer.email} size="sm" />
              </Link>
            ) : (
              <Link to="/sign-in" className={`${navLink} block`}>
                {m.nav_sign_in()}
              </Link>
            )}
          </div>
          <nav aria-label={m.nav_label()} className="hidden flex-1 lg:block">
            <ul className="flex gap-1">
              <li>
                <Link
                  to="/"
                  activeOptions={{ exact: true }}
                  className={navLink}
                  activeProps={{ className: 'bg-surface-muted text-primary', 'aria-current': 'page' }}
                >
                  {m.nav_home()}
                </Link>
              </li>
              <li>
                <Link
                  to="/status"
                  className={navLink}
                  activeProps={{ className: 'bg-surface-muted text-primary', 'aria-current': 'page' }}
                >
                  {m.nav_status()}
                </Link>
              </li>
            </ul>
          </nav>
          <div className="hidden lg:block">
            <LanguageSwitch />
          </div>
          <nav aria-label={m.account_label()} className="hidden lg:block">
            <ul className="flex items-center gap-1">
              {viewer ? (
                <>
                  <li>
                    <button
                      type="button"
                      className={navLink}
                      disabled={signingOut}
                      onClick={() => void signOutAndReload()}
                    >
                      {m.sign_out()}
                    </button>
                  </li>
                </>
              ) : (
                <li>
                  <Link
                    to="/sign-in"
                    className={navLink}
                    activeProps={{ className: 'bg-surface-muted text-primary', 'aria-current': 'page' }}
                  >
                    {m.nav_sign_in()}
                  </Link>
                </li>
              )}
            </ul>
          </nav>
        </div>
      </header>
      {/* Outside the header: the sticky header keeps its fixed height, which `scroll-padding-top` reserves. */}
      {signOutFailed && (
        <p role="alert" className="mx-auto w-full max-w-[1240px] px-4 pt-3 text-small text-danger sm:px-6">
          {m.sign_out_failed()}
        </p>
      )}
    </>
  );
}
