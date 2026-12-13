import { isIP } from 'node:net';

import * as z from 'zod';

export const API_LOGIN = 'enduva_api_login';
export const WORKER_LOGIN = 'enduva_worker_login';
export const FOOD_CATALOG_ROLE = 'food_catalog_app';

/**
 * Query parameters a `DATABASE_URL` may carry: TLS settings only. node-postgres (pg-connection-string) lets query
 * parameters override the URL, e.g. `?user=postgres` replaces the login and `?options=-c role=…` sets session
 * settings, so every other parameter is refused.
 */
const allowedDatabaseParams = new Set(['sslmode', 'sslrootcert', 'uselibpqcompat']);

/** The login node-postgres will use: the URL's user name, with no override. `<role>.<tenant>` is Supabase's pooler. */
function connectsAs(login: string, value: string): boolean {
  const url = URL.parse(value);
  if (url === null) return false;
  if ([...url.searchParams.keys()].some((key) => !allowedDatabaseParams.has(key))) return false;
  let user: string;
  try {
    user = decodeURIComponent(url.username);
  } catch {
    return false;
  }
  return user === login || user.startsWith(`${login}.`);
}

/** Postgres URL of a login role (ADR-0002). */
const databaseUrl = (login: string) =>
  z
    .url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// or postgresql:// URL' })
    .refine((value) => connectsAs(login, value), {
      error: `must connect as ${login} (ADR-0002), never as postgres or service_role, with no query parameters but sslmode, sslrootcert and uselibpqcompat`,
    });

/**
 * A decimal port number. Blank or whitespace-only values are rejected instead of coerced to 0, which would silently
 * bind an ephemeral port; an explicit `0` still asks for one.
 */
const port = z
  .string()
  .regex(/^\d+$/, 'must be a decimal port number')
  .transform(Number)
  .pipe(z.number().int().max(65_535));
const positiveInt = z.coerce.number().int().positive();

/** proxy-addr's named ranges, which Express accepts besides addresses and CIDRs. */
const proxyPresets = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** One trusted proxy: an IP address, a CIDR with a non-zero prefix, or a named range. A hop count isn't accepted. */
function isProxyEntry(entry: string): boolean {
  if (proxyPresets.has(entry)) return true;
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (family === 4 ? 32 : 128);
}

/**
 * Proxies whose `X-Forwarded-For` is trusted: comma-separated addresses or CIDRs of the ingress (Traefik in Dokploy).
 * Express only honours the header when the connecting peer is in this list, so a direct client can't spoof its IP.
 * Every listed peer can, so list only Traefik, never a shared network such as Dokploy's `dokploy-network`.
 */
const trustedProxies = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''),
  )
  .refine((entries) => entries.every(isProxyEntry), {
    error: 'must be comma-separated proxy IPs or CIDRs (or loopback, linklocal, uniquelocal), not a hop count',
  });

/** GlitchTip DSN (`https://<key>@errors.enduva.de/<project>`). Empty or unset turns error tracking off. */
const glitchtipDsn = z
  .string()
  .refine((value) => value === '' || URL.canParse(value), { error: 'must be a DSN URL, or empty' })
  .transform((value) => (value === '' ? undefined : value))
  .optional();

/**
 * Shared secret of the web server's SSR calls (public share page): with it, the API buckets throttling by the visitor
 * IP the web server forwards instead of the web container's own address (`src/client-ip.ts`). Empty or unset: the
 * forwarded IP is ignored.
 */
const internalClientIpSecret = z
  .string()
  .refine((value) => value === '' || value.length >= 32, { error: 'must be at least 32 characters, or empty' })
  .transform((value) => (value === '' ? undefined : value))
  .optional();

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** An exact issuer or project URL: https (plain http only on a loopback host), no trailing slash, query, fragment or credentials. */
function isIssuer(value: string): boolean {
  // An empty `?` or `#` leaves `search`/`hash` empty but would still swallow the appended JWKS path.
  if (value.includes('?') || value.includes('#')) return false;
  const url = URL.parse(value);
  if (url === null || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return false;
  // Already in normal form (lower-case host, no default port, no dot segments), so `iss` can be compared as a string.
  const normalized = url.href === value || url.href === `${value}/`;
  if (!normalized || value.endsWith('/')) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.has(url.hostname));
}

const nodeEnv = z.enum(['development', 'test', 'production']).default('development');
const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info');

/** Supabase project URL (`https://<project-ref>.supabase.co`), for the Auth Admin API and Storage. */
const supabaseUrl = z
  .string()
  .refine((value) => isIssuer(value) && URL.parse(value)?.pathname === '/', {
    error: 'must be the exact https project URL, no path or trailing slash (http only on a loopback host)',
  })
  .optional();
const supabaseSecretKey = z.string().min(1).optional();
const supabaseTogether = (env: { SUPABASE_URL?: string | undefined; SUPABASE_SECRET_KEY?: string | undefined }) =>
  (env.SUPABASE_URL === undefined) === (env.SUPABASE_SECRET_KEY === undefined);
const supabaseTogetherError = { error: 'must be set together with SUPABASE_URL', path: ['SUPABASE_SECRET_KEY'] };

const foodCatalogUrl = z
  .url({ protocol: /^postgres(ql)?$/ })
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      url.username === FOOD_CATALOG_ROLE &&
      url.password !== '' &&
      url.pathname.length > 1 &&
      [...url.searchParams.keys()].every((key) => allowedDatabaseParams.has(key))
    );
  }, `must connect as ${FOOD_CATALOG_ROLE} with a password and a database name, with TLS query parameters only`)
  .optional();

/**
 * Whether the privacy event log is in use (ADR-0007 → Modes). `false`: no connection to it is made, deletions and
 * consent changes proceed without being logged, nothing is bound or reconciled, and the replay refuses to run.
 */
const privacyLogEnabled = z
  .enum(['true', 'false'], { error: 'must be true or false' })
  .default('true')
  .transform((value) => value === 'true');

/** Parses a `PRIVACY_LOG_ENABLED` value with the same rule as the env schemas (the replay checks it on its own). */
export function parsePrivacyLogEnabled(value: string | undefined): boolean {
  const result = privacyLogEnabled.safeParse(value);
  if (!result.success) throw new InvalidEnvError('Invalid environment:\n  PRIVACY_LOG_ENABLED: must be true or false');
  return result.data;
}

/**
 * Enabled mode fails closed (ADR-0007 → Modes), whatever the deployment around it does: a log URL without a password
 * can never work, and in production an enabled log must be configured.
 */
const privacyLogUsable = (env: {
  NODE_ENV: string;
  PRIVACY_LOG_ENABLED: boolean;
  PRIVACY_LOG_DATABASE_URL?: string | undefined;
}) =>
  !env.PRIVACY_LOG_ENABLED ||
  (env.PRIVACY_LOG_DATABASE_URL === undefined
    ? env.NODE_ENV !== 'production'
    : (URL.parse(env.PRIVACY_LOG_DATABASE_URL)?.password ?? '') !== '');
const privacyLogUsableError = {
  error: 'must be set, with a password, while PRIVACY_LOG_ENABLED is true (required in production; ADR-0007 → Modes)',
  path: ['PRIVACY_LOG_DATABASE_URL'],
};

/** The privacy event log's own Postgres (ADR-0007), outside the Supabase project. */
const privacyLogUrl = z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// or postgresql:// URL' });

/** A 10-character Apple Team or Key ID. */
const appleId = z
  .string()
  .regex(/^[A-Z0-9]{10}$/, 'must be a 10-character Apple ID')
  .optional();

/** The AES-256 key for stored Apple refresh tokens: 32 bytes, base64 (`openssl rand -base64 32`). */
const tokenKey = z
  .string()
  .transform((value) => Buffer.from(value, 'base64'))
  .refine((key) => key.length === 32, { error: 'must be 32 bytes, base64-encoded' })
  .optional();

/**
 * Sign in with Apple (task 0.14), the same in the API and the worker. The key (`.p8`, base64 of the PEM) signs the
 * client secrets; the encryption key protects the stored refresh tokens. All four are set together or not at all:
 * without them Apple tokens are neither stored nor revoked.
 */
const appleFields = {
  APPLE_SIGNIN_TEAM_ID: appleId,
  APPLE_SIGNIN_KEY_ID: appleId,
  APPLE_SIGNIN_P8: z.string().min(1).optional(),
  APPLE_TOKEN_ENCRYPTION_KEY: tokenKey,
  /** Apple's auth server; a stub in tests. */
  APPLE_AUTH_URL: z
    .string()
    .refine(isIssuer, { error: 'must be an https URL without a trailing slash (http only on a loopback host)' })
    .default('https://appleid.apple.com'),
};

/**
 * The Hevy sync (#293), the same in the API and the worker. Without the encryption key it is off: connecting answers
 * `503 hevy_unavailable` and no sync runs.
 */
const hevyFields = {
  /** The AES-256 key for stored Hevy API keys: 32 bytes, base64 (`openssl rand -base64 32`), or empty. Never logged. */
  HEVY_KEY_ENCRYPTION_KEY: z
    .string()
    .transform((value) => (value === '' ? undefined : Buffer.from(value, 'base64')))
    .refine((key) => key === undefined || key.length === 32, { error: 'must be 32 bytes, base64-encoded, or empty' })
    .optional(),
  /** Hevy's public API; a fake in tests. */
  HEVY_API_URL: z
    .string()
    .refine(isIssuer, { error: 'must be an https URL without a trailing slash (http only on a loopback host)' })
    .default('https://api.hevyapp.com'),
};

/** Comma-separated exact origins (`https://enduva.de`): scheme, host and port, no path or trailing slash. */
const origins = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== ''),
  )
  .refine((entries) => entries.every((entry) => URL.parse(entry)?.origin === entry), {
    error: 'must be comma-separated origins such as https://enduva.de, without a path or trailing slash',
  });

/**
 * The landing page's contact form (#281, `POST /v1/contact`). The Turnstile secret and the sending-only Resend key
 * are set together; without them the form answers `503 contact_unavailable`.
 */
const contactFields = {
  /** Secret of the Turnstile widget whose site key the landing page uses. Never logged. */
  TURNSTILE_SECRET: z.string().min(1).optional(),
  /** Resend API key with sending access only (the one Supabase Auth and GlitchTip send with). Never logged. */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Where messages go (owner decision on #281). */
  CONTACT_TO: z.email().default('hello@binda.one'),
  /** Sender on the verified Resend domain; the sender's address goes into `Reply-To`. */
  CONTACT_FROM: z.string().min(1).default('Enduva <noreply@enduva.de>'),
  /** Origins whose pages may post to the form (CORS). */
  CONTACT_ORIGINS: origins.default(['https://enduva.de']),
};
const contactTogether = (env: { TURNSTILE_SECRET?: string | undefined; RESEND_API_KEY?: string | undefined }) =>
  (env.TURNSTILE_SECRET === undefined) === (env.RESEND_API_KEY === undefined);
const contactTogetherError = { error: 'must be set together with TURNSTILE_SECRET', path: ['RESEND_API_KEY'] };

/**
 * The AI provider (T17: OpenAI behind the AI SDK) and the model of each role (src/ai/models.ts). All four are set
 * together or not at all: without them AI is unavailable and nothing is sent.
 */
const AI_GROUP = ['OPENAI_API_KEY', 'AI_MODEL_FAST', 'AI_MODEL_SMART', 'AI_MODEL_VISION'] as const;
const aiFields = {
  /** Never logged. */
  OPENAI_API_KEY: z.string().min(1).optional(),
  AI_MODEL_FAST: z.string().min(1).optional(),
  AI_MODEL_SMART: z.string().min(1).optional(),
  AI_MODEL_VISION: z.string().min(1).optional(),
  /** AI calls per user in any 24 hours (P20): a regenerate past it is refused, an ingest queues none. */
  AI_DAILY_QUOTA: z.coerce.number().int().min(0).default(20),
};
const aiTogether = (env: Partial<Record<(typeof AI_GROUP)[number], unknown>>) =>
  AI_GROUP.every((name) => env[name] === undefined) || AI_GROUP.every((name) => env[name] !== undefined);
const aiTogetherError = { error: `must be set together: ${AI_GROUP.join(', ')}`, path: ['OPENAI_API_KEY'] };

const APPLE_GROUP = [
  'APPLE_SIGNIN_TEAM_ID',
  'APPLE_SIGNIN_KEY_ID',
  'APPLE_SIGNIN_P8',
  'APPLE_TOKEN_ENCRYPTION_KEY',
] as const;
const appleTogether = (env: Partial<Record<(typeof APPLE_GROUP)[number], unknown>>) =>
  APPLE_GROUP.every((name) => env[name] === undefined) || APPLE_GROUP.every((name) => env[name] !== undefined);
const appleTogetherError = { error: `must be set together: ${APPLE_GROUP.join(', ')}`, path: ['APPLE_SIGNIN_P8'] };

/** Environment of the API process. Every value is validated at boot; the process refuses to start otherwise. */
export const envSchema = z
  .object({
    NODE_ENV: nodeEnv,
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: port.default(3000),
    LOG_LEVEL: logLevel,
    /** Supabase transaction-pooler URL with the `enduva_api_login` role (ADR-0002). */
    DATABASE_URL: databaseUrl(API_LOGIN),
    /** Pool size per process (06-deployment → Connection budget). */
    DATABASE_POOL_MAX: positiveInt.max(100).default(10),
    /** How long a checkout may wait for a connection, queued or new, before it fails (node-postgres). */
    DATABASE_CONNECT_TIMEOUT_MS: positiveInt.max(60_000).default(5_000),
    /**
     * Supabase Auth issuer, compared exactly with a token's `iss`: `https://<project-ref>.supabase.co/auth/v1`, locally
     * `http://127.0.0.1:54321/auth/v1`. The JWKS is fetched from `<issuer>/.well-known/jwks.json`.
     */
    AUTH_ISSUER: z.string().refine(isIssuer, {
      error: 'must be the exact https issuer URL without a trailing slash (http only on a loopback host)',
    }),
    /** The one asymmetric algorithm the project signs access tokens with. HS256 and `none` are never accepted. */
    AUTH_JWT_ALGORITHM: z.enum(['ES256', 'RS256']).default('ES256'),
    /** Trusted ingress proxies (addresses/CIDRs). Empty: `X-Forwarded-For` is ignored and the socket peer is the client. */
    TRUST_PROXY: trustedProxies.default([]),
    /** Never logged. */
    INTERNAL_CLIENT_IP_SECRET: internalClientIpSecret,
    /** Requests per client IP, endpoint and window. */
    THROTTLE_LIMIT: positiveInt.default(100),
    THROTTLE_TTL_SECONDS: positiveInt.default(60),
    GLITCHTIP_DSN: glitchtipDsn,
    /**
     * Supabase project URL and secret key for Storage: the API streams private files (data exports) to their owner
     * (02-architecture → Authorisation). Set together; without them file downloads answer `503 storage_unavailable`.
     */
    SUPABASE_URL: supabaseUrl,
    /** Never logged. */
    SUPABASE_SECRET_KEY: supabaseSecretKey,
    /**
     * The secret key the API calls Supabase Auth at `AUTH_ISSUER` with (ADR-0010: the session check, the Admin API).
     * Defaults to `SUPABASE_SECRET_KEY`; set only where Auth and Storage keys differ (tests). Without either, every
     * authenticated request answers `503 auth_unavailable`. Never logged.
     */
    AUTH_SECRET_KEY: supabaseSecretKey,
    ...appleFields,
    /** Shared catalog Postgres, as its runtime role. When unset, use DATABASE_URL. */
    FOOD_CATALOG_DATABASE_URL: foodCatalogUrl,
    /**
     * The privacy event log's Postgres (ADR-0007), outside the Supabase project. Without it account deletions and
     * consent changes answer `503 privacy_log_unavailable`. Carries a password: never logged.
     */
    PRIVACY_LOG_ENABLED: privacyLogEnabled,
    PRIVACY_LOG_DATABASE_URL: privacyLogUrl.optional(),
    /** Apple client IDs: the iOS bundle ID and the web Services ID. A token is revoked with the one it came from. */
    APPLE_IOS_CLIENT_ID: z.string().min(1).default('de.enduva.app'),
    APPLE_WEB_CLIENT_ID: z.string().min(1).default('de.enduva.web'),
    /** Where Apple returns the web re-auth (apps/web `/auth/apple`): a return URL of the Services ID. */
    APPLE_WEB_REDIRECT_URI: z.url({ protocol: /^https?$/ }).default('https://app.enduva.de/auth/apple'),
    ...contactFields,
    ...aiFields,
    ...hevyFields,
    /** The API's public URL, without a trailing slash: the base of Hevy webhook URLs and meal-photo upload links. */
    API_PUBLIC_URL: z
      .string()
      .refine(isIssuer, { error: 'must be an https URL without a trailing slash (http only on a loopback host)' })
      .default('https://api.enduva.de'),
  })
  .refine(supabaseTogether, supabaseTogetherError)
  .refine((env) => env.NODE_ENV !== 'production' || (env.AUTH_SECRET_KEY ?? env.SUPABASE_SECRET_KEY) !== undefined, {
    error: 'is required in production: the session check calls Supabase Auth with it (ADR-0010)',
    path: ['SUPABASE_SECRET_KEY'],
  })
  .refine(appleTogether, appleTogetherError)
  .refine(privacyLogUsable, privacyLogUsableError)
  .refine(contactTogether, contactTogetherError)
  .refine(aiTogether, aiTogetherError);

export type Env = z.output<typeof envSchema>;

/** Environment of the worker process (`dist/worker.js`). */
export const workerEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    /** Supabase session-pooler URL with the `enduva_worker_login` role (ADR-0002, 06-deployment → Connections). */
    DATABASE_URL: databaseUrl(WORKER_LOGIN),
    /** Pool size per process, pg-boss maintenance included (06-deployment → Connection budget). */
    DATABASE_POOL_MAX: positiveInt.max(100).default(5),
    GLITCHTIP_DSN: glitchtipDsn,
    /**
     * Supabase project URL for the Auth Admin API and Storage (account deletion, data export). Set together with the
     * secret key; without both the worker runs neither (local image checks).
     */
    SUPABASE_URL: supabaseUrl,
    /** Supabase secret key (`sb_secret_…`), for the Auth Admin API and Storage. Never logged. */
    SUPABASE_SECRET_KEY: supabaseSecretKey,
    /** Shared catalog Postgres, as its runtime role. When unset, use DATABASE_URL. */
    FOOD_CATALOG_DATABASE_URL: foodCatalogUrl,
    /**
     * The privacy event log (ADR-0007), as its runtime role: the worker records deletions that are in the log but not
     * in the database. Unset: it doesn't. Carries a password: never logged.
     */
    PRIVACY_LOG_ENABLED: privacyLogEnabled,
    PRIVACY_LOG_DATABASE_URL: z
      .string()
      .regex(/^postgres(ql)?:\/\/[^\s]+$/, 'must be a postgresql:// URL')
      .optional(),
    ...appleFields,
    ...aiFields,
    ...hevyFields,
  })
  .refine(supabaseTogether, supabaseTogetherError)
  .refine(appleTogether, appleTogetherError)
  .refine(privacyLogUsable, privacyLogUsableError)
  .refine(aiTogether, aiTogetherError);

export type WorkerEnv = z.output<typeof workerEnvSchema>;

/**
 * Environment of the privacy-log replay (`dist/privacy-replay.js`, ADR-0007), run against a restored system before
 * the API and the worker start. It records deletions and consents as the API login and purges as the worker login.
 */
export const replayEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    API_DATABASE_URL: databaseUrl(API_LOGIN),
    WORKER_DATABASE_URL: databaseUrl(WORKER_LOGIN),
    /** Never logged. */
    PRIVACY_LOG_DATABASE_URL: privacyLogUrl,
    /**
     * For a restored database that isn't bound to a log yet only (ADR-0007): the identity of the log to replay, which
     * the operator read from that log and verified. Replay binds the database to it, and only if the log matches.
     */
    PRIVACY_LOG_EXPECTED_INSTANCE: z.uuid().optional(),
    SUPABASE_URL: supabaseUrl.unwrap(),
    /** Never logged. */
    SUPABASE_SECRET_KEY: supabaseSecretKey.unwrap(),
    ...appleFields,
  })
  .refine(appleTogether, appleTogetherError);

export type ReplayEnv = z.output<typeof replayEnvSchema>;

/** Parses the replay's environment, with the same error rules as `loadEnv`. */
export function loadReplayEnv(source: Readonly<Record<string, string | undefined>>): ReplayEnv {
  return parseEnv(replayEnvSchema, source);
}

export class InvalidEnvError extends Error {
  override readonly name = 'InvalidEnvError';
}

/**
 * Parses the environment. The error lists the offending variable names and the rules they break, never their
 * values: `DATABASE_URL` carries a password.
 */
export function loadEnv(source: Readonly<Record<string, string | undefined>>): Env {
  return parseEnv(envSchema, source);
}

/** Parses the worker's environment, with the same error rules as `loadEnv`. */
export function loadWorkerEnv(source: Readonly<Record<string, string | undefined>>): WorkerEnv {
  return parseEnv(workerEnvSchema, source);
}

function parseEnv<T extends z.ZodType>(schema: T, source: Readonly<Record<string, string | undefined>>): z.output<T> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join('.');
    const message = issue.code === 'invalid_type' && source[name] === undefined ? 'is required' : issue.message;
    return `  ${name}: ${message}`;
  });
  throw new InvalidEnvError(`Invalid environment:\n${problems.join('\n')}`);
}
