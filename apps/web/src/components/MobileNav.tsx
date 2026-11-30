import { Link, useRouterState } from '@tanstack/react-router';
import { type MouseEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { m } from '../paraglide/messages.js';
import type { SignOut } from '../auth/useSignOut';
import { AccountSummary, AppNavItems, dataSourcesUrl, footerItem, InfoLinks, navActive, navItem } from './AppNav';
import { BrandMark } from './BrandMark';
import { Icon } from './icons';
import { LanguageSwitch } from './LanguageSwitch';

/** The `lg` breakpoint, from which the desktop header and sidebar take over. */
const DESKTOP = '(width >= 64rem)';

const iconButton = 'flex size-11 shrink-0 items-center justify-center';
const iconBox = 'flex size-9 items-center justify-center rounded-md border border-border bg-surface';

type Props = Readonly<{ viewer: { email: string } | null | undefined; signOut: SignOut }>;

/**
 * The phone navigation of the Stitch "Enduva Nordic — Web App (Mobile Nav)" screen: a menu button in the top bar that
 * opens a 288 px sheet from the left, with the navigation at the top and the account at the bottom. A native
 * `<dialog>` opened with `showModal()` makes the page behind it inert, moves focus in and closes on Escape. A click on
 * the backdrop or a link, any navigation and reaching the desktop breakpoint close it too, and focus goes back to the
 * menu button.
 */
export function MobileNav({ viewer, signOut }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const href = useRouterState({ select: (state) => state.location.href });

  const close = () => dialog.current?.close();
  // Back/forward and redirects close the sheet as well.
  useEffect(() => close(), [href]);
  // The sheet's contents exist only while it is open (a closed sheet would repeat the page's links and the email in the
  // DOM), so it opens once they are rendered: before paint, so focus lands in them and the slide-in shows them.
  useLayoutEffect(() => {
    if (open && dialog.current?.open === false) dialog.current.showModal();
  }, [open]);
  // From `lg` the trigger is hidden; a sheet left open there would keep the desktop shell inert.
  useEffect(() => {
    const desktop = window.matchMedia(DESKTOP);
    const onChange = () => {
      if (desktop.matches) close();
    };
    desktop.addEventListener('change', onChange);
    return () => desktop.removeEventListener('change', onChange);
  }, []);

  /** The sheet fills the dialog box, so a click on the dialog itself is on the backdrop. A plain click on a link closes it too, also when it points at the current page; modified clicks open elsewhere and leave it open. */
  const onClick = (event: MouseEvent<HTMLDialogElement>) => {
    const modified = event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (event.target === event.currentTarget) close();
    else if (!modified && event.target instanceof Element && event.target.closest('a') !== null) close();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`${iconButton} -ml-1 lg:hidden`}
        aria-label={m.menu_open()}
        aria-haspopup="dialog"
        aria-controls={id}
        aria-expanded={open}
        onClick={() => {
          setOpen(true);
        }}
      >
        <span className={iconBox}>
          <Icon name="menu" />
        </span>
      </button>
      <dialog
        ref={dialog}
        id={id}
        aria-label={m.menu_label()}
        className="nav-drawer"
        onClose={() => {
          setOpen(false);
          button.current?.focus();
        }}
        onClick={onClick}
      >
        {open && (
          <div className="flex min-h-full flex-col justify-between gap-8 p-6">
            <div className="flex flex-col gap-8">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 font-headline text-lead font-bold">
                  <BrandMark />
                  Enduva
                </span>
                <button type="button" className={`${iconButton} -mr-1`} aria-label={m.menu_close()} onClick={close}>
                  <span className={iconBox}>
                    <Icon name="close" />
                  </span>
                </button>
              </div>
              {viewer ? (
                <nav aria-label={m.app_nav_label()}>
                  <ul className="flex flex-col gap-1">
                    <AppNavItems />
                  </ul>
                </nav>
              ) : (
                <nav aria-label={m.nav_label()}>
                  <ul className="flex flex-col gap-1">
                    <li>
                      <Link to="/" activeOptions={{ exact: true }} className={navItem} activeProps={navActive}>
                        {({ isActive }) => (
                          <>
                            <Icon name="home" filled={isActive} />
                            {m.nav_home()}
                          </>
                        )}
                      </Link>
                    </li>
                    <li>
                      <Link to="/status" className={navItem} activeProps={navActive}>
                        {({ isActive }) => (
                          <>
                            <Icon name="status" filled={isActive} />
                            {m.nav_status()}
                          </>
                        )}
                      </Link>
                    </li>
                  </ul>
                </nav>
              )}
            </div>
            <div className="flex flex-col gap-3 border-t border-border pt-4">
              {viewer && <AccountSummary email={viewer.email} />}
              <div>
                <ul className="flex flex-col">
                  {viewer ? (
                    <InfoLinks />
                  ) : (
                    <li>
                      <a href={dataSourcesUrl()} className={footerItem}>
                        <Icon name="info" size={18} />
                        {m.nav_about()}
                      </a>
                    </li>
                  )}
                </ul>
                <nav aria-label={m.account_label()}>
                  {viewer ? (
                    <button type="button" className={footerItem} disabled={signOut.pending} onClick={signOut.start}>
                      <Icon name="logout" size={18} />
                      {m.sign_out()}
                    </button>
                  ) : (
                    <Link to="/sign-in" className={footerItem}>
                      <Icon name="login" size={18} />
                      {m.nav_sign_in()}
                    </Link>
                  )}
                  {signOut.failed && (
                    <p role="alert" className="mt-1 px-4 text-small text-danger">
                      {m.sign_out_failed()}
                    </p>
                  )}
                </nav>
              </div>
              <div className="px-2">
                <LanguageSwitch />
              </div>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
