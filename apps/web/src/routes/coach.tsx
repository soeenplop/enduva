import { createFileRoute, redirect } from '@tanstack/react-router';
import { CoachChatPage } from '../ai/CoachChat';
import { m } from '../paraglide/messages.js';

/** The coach chat (#86): signed in only. */
export const Route = createFileRoute('/coach')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    return { userId: context.viewer.id };
  },
  head: () => ({ meta: [{ title: `${m.coach_title()} · ${m.meta_title()}` }] }),
  component: CoachRoute,
});

function CoachRoute() {
  const { userId } = Route.useRouteContext();
  return <CoachChatPage userId={userId} />;
}
