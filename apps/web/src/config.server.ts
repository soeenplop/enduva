/**
 * Server-side configuration, read from the environment at call time (not at build time), so one image runs in every
 * environment (0.12a). Only server code may import this file.
 */

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
};

function required(name: string, devDefault?: string): string {
  const value = env(name) ?? (import.meta.env.PROD ? undefined : devDefault);
  if (value === undefined) throw new Error(`${name} is not set`);
  return value;
}

/** API origin for server-side calls. Required in production builds; `pnpm dev` defaults to the local API. */
export function apiBaseUrl(): string {
  return new URL(required('ENDUVA_API_URL', 'http://127.0.0.1:3000')).href;
}

/** Supabase project URL (Auth lives under `/auth/v1`). `pnpm dev` defaults to the local stack. */
export function authBaseUrl(): string {
  return new URL(required('ENDUVA_AUTH_URL', 'http://127.0.0.1:54321')).href;
}

/** Supabase publishable key, sent as `apikey`. Always required: locally it comes from `supabase status`. */
export function authPublishableKey(): string {
  return required('ENDUVA_AUTH_PUBLISHABLE_KEY');
}

/**
 * The public origin of this web app (`https://app.enduva.de`). It decides the session cookie's `Secure`
 * flag and builds the OAuth callback URL, so it never comes from request headers in production. `pnpm dev` falls back
 * to the request's own origin.
 */
export function webOrigin(requestUrl: string): string {
  const value = env('ENDUVA_WEB_ORIGIN');
  if (value !== undefined) return new URL(value).origin;
  if (import.meta.env.PROD) throw new Error('ENDUVA_WEB_ORIGIN is not set');
  return new URL(requestUrl).origin;
}

/**
 * MapLibre style URL. Production points at the first-party tile proxy (`https://tiles.enduva.de`, task 0.12f), so
 * the browser never requests tiles, glyphs or sprites from a third party. `pnpm dev` defaults to the local proxy
 * (`deploy/compose.yaml`, port 3003).
 */
export function mapStyleUrl(): string {
  return new URL(required('ENDUVA_MAP_STYLE_URL', 'http://127.0.0.1:3003/styles/liberty')).href;
}

/** Cloudflare's documented test site key: always passes, and only works with the test secret (supabase/config.toml). */
const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';

/** Turnstile site key (public). `pnpm dev` defaults to Cloudflare's test key. */
export function turnstileSiteKey(): string {
  return required('ENDUVA_TURNSTILE_SITE_KEY', TURNSTILE_TEST_SITE_KEY);
}

/** DSN of the GlitchTip `web` project, for the server and (public) the browser. Unset turns error tracking off. */
export function glitchtipDsn(): string | undefined {
  return env('ENDUVA_GLITCHTIP_DSN');
}

/** The web Services ID of Sign in with Apple, for the re-auth before account deletion (task 0.14). */
export function appleWebClientId(): string {
  return env('ENDUVA_APPLE_CLIENT_ID') ?? 'de.enduva.web';
}

/**
 * Shared secret with the API (`INTERNAL_CLIENT_IP_SECRET` there): SSR calls that the API throttles per client (public
 * share page) send the visitor's IP with it, so visitors don't share the web container's bucket. Unset: not sent.
 */
export function internalClientIpSecret(): string | undefined {
  return env('ENDUVA_INTERNAL_CLIENT_IP_SECRET');
}
