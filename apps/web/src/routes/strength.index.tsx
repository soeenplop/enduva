import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/strength/')({
  beforeLoad: () => {
    throw redirect({ to: '/strength/exercises', replace: true });
  },
});
