import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';

/** The nutrition section (Phase 3): signed in only; its pages read the account from `userId`. */
export const Route = createFileRoute('/nutrition')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  component: Outlet,
});
