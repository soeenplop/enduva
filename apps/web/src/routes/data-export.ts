import { createFileRoute } from '@tanstack/react-router';
import { downloadExport } from '../profile/data-export.server';

// The profile page's "Download" link (task 0.13c): the ZIP, streamed from the API with this browser's session.
export const Route = createFileRoute('/data-export')({
  server: { handlers: { GET: ({ request }) => downloadExport(request) } },
});
