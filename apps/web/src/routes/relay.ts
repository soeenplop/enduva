import { createFileRoute } from '@tanstack/react-router';
import { glitchtipDsn } from '../config.server';
import { tunnelEnvelope } from '../error-tracking/tunnel.server';

// The browser SDK's tunnel to GlitchTip (`TUNNEL_PATH` in src/error-tracking/client.tsx).
export const Route = createFileRoute('/relay')({
  server: { handlers: { ANY: ({ request }) => tunnelEnvelope(request, glitchtipDsn()) } },
});
