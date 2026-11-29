// Error tracking of the web server (0.12e): unexpected server-function errors go to the GlitchTip `web` project.
// The SSR bundle runs without node_modules (deploy/Dockerfile), so this is `@sentry/core`'s server client with a
// fetch transport, bundled, instead of `@sentry/node` and its OpenTelemetry stack. Off unless
// `ENDUVA_GLITCHTIP_DSN` is set; every event passes the shared privacy scrubber (`@enduva/error-tracking`).
import { privacyOptions } from '@enduva/error-tracking';
import {
  captureException,
  createStackParser,
  createTransport,
  dedupeIntegration,
  initAndBind,
  linkedErrorsIntegration,
} from '@sentry/core';
import { nodeStackLineParser, ServerRuntimeClient, type ServerRuntimeClientOptions } from '@sentry/core/server';

/** Starts the server SDK if a DSN is configured. */
export function initServerErrorTracking(dsn: string | undefined): void {
  if (dsn === undefined) return;
  initAndBind<ServerRuntimeClient, ServerRuntimeClientOptions>(ServerRuntimeClient, {
    dsn,
    environment: import.meta.env.MODE,
    platform: 'node',
    runtime: { name: 'node', version: process.version },
    initialScope: { tags: { service: 'web' } },
    integrations: [linkedErrorsIntegration(), dedupeIntegration()],
    stackParser: createStackParser(nodeStackLineParser()),
    transport: (options) =>
      createTransport(options, async ({ body }) => {
        // `slice()` copies a byte body into a plain ArrayBuffer-backed array, which `fetch` accepts.
        const payload = typeof body === 'string' ? body : body.slice();
        const response = await fetch(options.url, { method: 'POST', body: payload, headers: options.headers ?? {} });
        return { statusCode: response.status };
      }),
    ...privacyOptions,
  });
}

/**
 * Reports an unexpected server error. Start turns thrown errors into responses itself, so this is called where
 * they surface: the `serverErrors` middleware and `guarded` (src/auth). A no-op while the SDK is off.
 */
export function captureServerError(error: unknown): void {
  captureException(error);
}
