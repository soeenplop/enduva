import { createFileRoute } from '@tanstack/react-router';
import { finishAppleReauth } from '../../auth/apple.server';

// Apple returns the re-auth before account deletion here (a return URL of the Services ID, task 0.14).
export const Route = createFileRoute('/auth/apple')({
  server: { handlers: { GET: ({ request }) => finishAppleReauth(request) } },
});
