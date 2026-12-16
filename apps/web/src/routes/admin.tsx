import { createFileRoute, notFound, redirect } from '@tanstack/react-router';
import { AdminPage, adminFlagsQuery } from '../admin/AdminPage';
import { viewerQuery } from '../auth/queries';
import { m } from '../paraglide/messages.js';

/**
 * The admin area (task 5.3, ADR-0012). The loader asks the API (through a server function, with the session's token)
 * before anything renders: a user who isn't an admin gets the ordinary 404, so the page doesn't even show it exists.
 * The API checks the role again on every admin request.
 */
export const Route = createFileRoute('/admin')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  loader: async ({ context, location }) => {
    const flags = await context.queryClient.fetchQuery({ ...adminFlagsQuery(context.userId), staleTime: 0 });
    if (flags === 'forbidden') throw notFound();
    if (flags === 'account_changed') throw redirect({ href: location.href });
    if (flags === null) {
      // The API refused the session and the server dropped it; the cached viewer goes too, or /sign-in would send
      // the browser straight back here.
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
  },
  head: () => ({ meta: [{ title: `${m.admin_title()} · ${m.meta_title()}` }, { name: 'robots', content: 'noindex' }] }),
  component: AdminRoute,
});

function AdminRoute() {
  const { userId } = Route.useRouteContext();
  return <AdminPage userId={userId} />;
}
