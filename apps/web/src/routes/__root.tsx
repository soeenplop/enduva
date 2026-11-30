import type { ReactNode } from 'react';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import { tokens } from '@enduva/ui/tokens';
import manrope from '@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2?url';
import sourceSans from '@fontsource-variable/source-sans-3/files/source-sans-3-latin-wght-normal.woff2?url';
import { viewerQuery } from '../auth/queries';
import { useQuery } from '@tanstack/react-query';
import { AppHeader } from '../components/AppHeader';
import { AppSidebar } from '../components/AppSidebar';
import { useSignOut } from '../auth/useSignOut';
import { ErrorTracking, errorTrackingQuery } from '../error-tracking/client';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import type { RouterContext } from '../router';
import stylesheet from '../styles.css?url';

export const Route = createRootRouteWithContext<RouterContext>()({
  // Every page knows whether someone is signed in; the session itself stays on the server.
  beforeLoad: async ({ context }) => ({ viewer: await context.queryClient.ensureQueryData(viewerQuery) }),
  // The error-tracking DSN, fetched once with the first page (SSR) and then cached.
  loader: ({ context }) => context.queryClient.ensureQueryData(errorTrackingQuery),
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'color-scheme', content: 'light dark' },
      { title: m.meta_title() },
    ],
    links: [
      { rel: 'preload', href: manrope, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
      { rel: 'preload', href: sourceSans, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' },
      { rel: 'stylesheet', href: stylesheet },
      // Copied from assets/brand/final/web by scripts/build.mjs.
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ],
  }),
  // The shell wraps every page, the error and not-found pages included.
  shellComponent: RootDocument,
  component: Outlet,
});

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang={getLocale()}>
      <head>
        <HeadContent />
        {/* Rendered here rather than in `head()`, which keeps only one meta tag per name. */}
        <meta name="theme-color" content={tokens.colors.light.background} media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content={tokens.colors.dark.background} media="(prefers-color-scheme: dark)" />
      </head>
      <body className="flex min-h-screen flex-col bg-background font-body text-body text-text">
        <a
          className="absolute -top-full left-4 z-30 rounded-md bg-surface px-4 py-2 font-semibold focus:top-4"
          href="#main"
        >
          {m.skip_to_content()}
        </a>
        <Shell>{children}</Shell>
        <ErrorTracking />
        <Scripts />
      </body>
    </html>
  );
}

/**
 * Signed in: from `lg` the sidebar beside the page, below it the top bar above it (its menu sheet has the links).
 * Signed out: the top bar and the page, centred.
 */
function Shell({ children }: Readonly<{ children: ReactNode }>) {
  const { data: viewer } = useQuery(viewerQuery);
  const signOut = useSignOut();
  // Outside the header: the sticky header keeps its fixed height, which `scroll-padding-top` reserves.
  const signOutFailed = signOut.failed && (
    <p role="alert" className="px-4 pt-3 text-small text-danger sm:px-6 lg:px-8">
      {m.sign_out_failed()}
    </p>
  );
  if (!viewer)
    return (
      <>
        <AppHeader viewer={viewer} signOut={signOut} />
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1240px] min-w-0 flex-1 px-4 py-4 sm:px-6 sm:py-8 lg:py-10"
        >
          {children}
        </main>
      </>
    );
  return (
    <div className="flex flex-1 flex-col lg:flex-row">
      <AppSidebar email={viewer.email} signOut={signOut} />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader viewer={viewer} signOut={signOut} />
        {signOutFailed}
        <main id="main" tabIndex={-1} className="w-full min-w-0 flex-1 px-4 py-4 sm:px-6 sm:py-8 lg:px-8">
          {children}
        </main>
      </div>
    </div>
  );
}
