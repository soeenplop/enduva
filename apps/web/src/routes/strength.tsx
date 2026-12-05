import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';

/** The strength section (task 2.4): signed in only; its pages read the account from `userId`. */
export const Route = createFileRoute('/strength')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  component: Outlet,
});
