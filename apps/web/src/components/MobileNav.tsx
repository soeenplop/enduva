import { Link, useRouterState } from '@tanstack/react-router';
import { type MouseEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { m } from '../paraglide/messages.js';
import { BrandMark } from './BrandMark';
import { Icon, type IconName } from './icons';
import { LanguageSwitch } from './LanguageSwitch';

/** The `lg` breakpoint, from which the desktop header and sidebar take over. */
const DESKTOP = '(width >= 64rem)';

const item =
  'flex min-h-11 items-center gap-3 rounded-md border border-transparent px-4 py-2 text-label leading-5 font-semibold text-muted hover:bg-surface hover:text-text';
const active = { className: 'border-border! bg-surface text-primary', 'aria-current': 'page' } as const;
const row =
  'flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-caption font-semibold text-muted hover:bg-surface hover:text-text disabled:cursor-not-allowed disabled:opacity-60';
const iconButton = 'flex size-11 shrink-0 items-center justify-center';
const iconBox = 'flex size-9 items-center justify-center rounded-md border border-border bg-surface';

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

type Props = Readonly<{
  viewer: { email: string } | null | undefined;
  signingOut: boolean;
  signOutFailed: boolean;
  onSignOut: () => void;
}>;

/**
 * The phone navigation of the Stitch "Enduva Nordic — Web App (Mobile Nav)" screen: a menu button in the top bar that
 * opens a 288 px sheet from the left, with the navigation at the top and the account at the bottom. A native
 * `<dialog>` opened with `showModal()` makes the page behind it inert, moves focus in and closes on Escape. A click on
 * the backdrop or a link, any navigation and reaching the desktop breakpoint close it too, and focus goes back to the
 * menu button.
 */
export function MobileNav({ viewer, signingOut, signOutFailed, onSignOut }: Props) {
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

  /** A sheet link; `hash` targets a section of the profile, which then counts as active only with that hash. */
  const link = (to: '/' | '/status' | '/profile', icon: IconName, label: string, hash?: string) => (
    <li>
      <Link
        to={to}
        {...(hash === undefined ? {} : { hash })}
        activeOptions={{ exact: to === '/', includeHash: hash !== undefined }}
        className={item}
        activeProps={active}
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
              <nav aria-label={m.nav_label()}>
                <ul className="flex flex-col gap-1">
                  {link('/', 'home', viewer ? m.nav_today() : m.nav_home())}
                  {link('/status', 'status', m.nav_status())}
                  {viewer && (
                    <>
                      {link('/profile', 'person', m.nav_profile())}
                      {link('/profile', 'consent', m.nav_consent(), 'consent-title')}
                      {link('/profile', 'download', m.nav_data_export(), 'data-export-title')}
                      {link('/profile', 'delete', m.nav_delete_account(), 'delete-account-title')}
                    </>
                  )}
                </ul>
              </nav>
            </div>
            <div className="flex flex-col gap-2 border-t border-border pt-4">
              {viewer && (
                <div className="flex items-center gap-3 px-2 pb-2">
                  <Avatar email={viewer.email} size="md" />
                  <span className="min-w-0 text-label leading-5 font-semibold break-words">{viewer.email}</span>
                </div>
              )}
              <nav aria-label={m.account_label()}>
                {viewer ? (
                  <button type="button" className={row} disabled={signingOut} onClick={onSignOut}>
                    <Icon name="logout" size={18} />
                    {m.sign_out()}
                  </button>
                ) : (
                  <Link to="/sign-in" className={row}>
                    <Icon name="login" size={18} />
                    {m.nav_sign_in()}
                  </Link>
                )}
                {signOutFailed && (
                  <p role="alert" className="mt-1 px-2 text-small text-danger">
                    {m.sign_out_failed()}
                  </p>
                )}
              </nav>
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
