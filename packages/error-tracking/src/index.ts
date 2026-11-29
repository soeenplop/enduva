// Privacy scrubber for error events (0.12e, 06-deployment → Observability). Every JS client and server passes
// `privacyOptions` to its Sentry SDK, so nothing leaves the process that could carry health data or secrets.
//
// It works by allowlist: an event keeps only the fields listed here, so a field a future SDK adds is dropped,
// not sent. Request and response bodies, cookies, headers, query strings, `extra`, local variables and console
// breadcrumbs never pass. The only user field is a pseudonymous `id` (our internal user ID, never an email), and
// `ip_address: null` tells the server not to fill in the client IP. Strings that pass (messages, exception values,
// URLs) lose query strings, fragments, credentials, bearer tokens, JWTs, email addresses, serialized objects and
// double-quoted values.
import type { Breadcrumb, ErrorEvent, Event, Exception, User } from '@sentry/core';

const FILTERED = '[Filtered]';

/** Top-level event fields that never carry request data, user input or health data. */
const eventFields = [
  'event_id',
  'timestamp',
  'start_timestamp',
  'level',
  'platform',
  'logger',
  'server_name',
  'release',
  'dist',
  'environment',
  'sdk',
  'modules',
  'fingerprint',
  'type',
  'debug_meta',
  'sdkProcessingMetadata',
] as const;

/**
 * Contexts the SDKs fill from the runtime itself, never from a request or the app's data. Not `trace`: its span
 * data can hold request URLs and attributes.
 */
const contextFields = new Set(['app', 'browser', 'culture', 'device', 'os', 'runtime']);

/** Breadcrumb `data` keys that pass; URLs among them lose their query string and fragment. */
const breadcrumbDataFields = new Set(['method', 'status_code', 'url', 'from', 'to']);
const urlFields = new Set(['url', 'from', 'to']);

const stringRules: readonly (readonly [RegExp, string])[] = [
  // Credentials in a URL (`postgres://user:password@host`).
  [/(\/\/)[^\s/?#@]+@/g, `$1${FILTERED}@`],
  // Query strings and fragments with parameters, e.g. signed URLs and `#access_token=…`.
  [/[?#][\w.~%-]+=[^\s"'<>]*/g, `?${FILTERED}`],
  [/\b(bearer|basic)\s+[\w.~+/=-]+/gi, `$1 ${FILTERED}`],
  // JWTs (header and payload are base64url JSON, so they start with `eyJ`).
  [/\beyJ[\w-]*\.[\w-]*\.[\w-]*/g, FILTERED],
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, FILTERED],
  // Serialized objects, e.g. a request body echoed into a message, keys included.
  [/\{.*\}/gs, `{${FILTERED}}`],
  // Quoted values: Postgres and JSON.parse echo the offending input in double quotes.
  [/"[^"]*"/g, `"${FILTERED}"`],
];

/** A free-text string with secrets, signed-URL parameters and email addresses replaced. */
export function scrubString(value: string): string {
  return stringRules.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
}

/** A URL without credentials, query string and fragment. */
export function scrubUrl(value: string): string {
  return value.replace(/[?#].*$/s, '').replace(/(\/\/)[^/@]+@/, '$1');
}

function scrubUser(user: User | undefined): User {
  const id = user?.id;
  // Only our internal IDs (UUIDs, numbers); anything else may be an email or name.
  const pseudonymous = typeof id === 'number' || (typeof id === 'string' && /^[\w-]+$/.test(id));
  return pseudonymous ? { id, ip_address: null } : { ip_address: null };
}

function scrubException({ type, value, module, thread_id, mechanism, stacktrace }: Exception): Exception {
  const scrubbed: Exception = {};
  if (type !== undefined) scrubbed.type = type;
  if (value !== undefined) scrubbed.value = scrubString(value);
  if (module !== undefined) scrubbed.module = module;
  if (thread_id !== undefined) scrubbed.thread_id = thread_id;
  // `mechanism.data` can name handlers and arguments; the rest describes how the error was caught.
  if (mechanism !== undefined) {
    const { data: _data, ...rest } = mechanism;
    scrubbed.mechanism = rest;
  }
  if (stacktrace?.frames !== undefined) {
    // Local variables (`vars`) can hold any value the code was working with.
    scrubbed.stacktrace = { frames: stacktrace.frames.map(({ vars: _vars, ...frame }) => frame) };
  }
  return scrubbed;
}

/** `beforeBreadcrumb`: drops console breadcrumbs and keeps only method, status and query-free URLs of the rest. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  const { type, level, category, message, timestamp, data } = breadcrumb;
  // Console output can contain anything the code logged.
  if (category === 'console') return null;
  const scrubbed: Breadcrumb = {};
  if (type !== undefined) scrubbed.type = type;
  if (level !== undefined) scrubbed.level = level;
  if (category !== undefined) scrubbed.category = category;
  if (timestamp !== undefined) scrubbed.timestamp = timestamp;
  if (message !== undefined) scrubbed.message = scrubString(message);
  if (data !== undefined) {
    const kept = Object.entries(data)
      .filter(([key, value]) => breadcrumbDataFields.has(key) && ['string', 'number'].includes(typeof value))
      .map(([key, value]) => [key, urlFields.has(key) && typeof value === 'string' ? scrubUrl(value) : value]);
    if (kept.length > 0) scrubbed.data = Object.fromEntries(kept);
  }
  return scrubbed;
}

/** `beforeSend`: the event reduced to the allowlisted fields, with every passing string scrubbed. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const scrubbed: Event = {};
  for (const field of eventFields) {
    if (event[field] !== undefined) Object.assign(scrubbed, { [field]: event[field] });
  }
  scrubbed.user = scrubUser(event.user);
  if (event.message !== undefined) scrubbed.message = scrubString(event.message);
  // `logentry.params` are the values formatted into the message.
  if (event.logentry?.message !== undefined) scrubbed.logentry = { message: scrubString(event.logentry.message) };
  if (event.transaction !== undefined) scrubbed.transaction = scrubUrl(event.transaction);
  if (event.request !== undefined) {
    const { method, url } = event.request;
    scrubbed.request = {};
    if (method !== undefined) scrubbed.request.method = method;
    if (url !== undefined) scrubbed.request.url = scrubUrl(url);
  }
  if (event.exception?.values !== undefined) {
    scrubbed.exception = { values: event.exception.values.map(scrubException) };
  }
  if (event.contexts !== undefined) {
    scrubbed.contexts = Object.fromEntries(Object.entries(event.contexts).filter(([key]) => contextFields.has(key)));
  }
  if (event.tags !== undefined) {
    scrubbed.tags = Object.fromEntries(
      Object.entries(event.tags).map(([key, value]) => [key, typeof value === 'string' ? scrubString(value) : value]),
    );
  }
  if (event.breadcrumbs !== undefined) {
    scrubbed.breadcrumbs = event.breadcrumbs.flatMap((breadcrumb) => scrubBreadcrumb(breadcrumb) ?? []);
  }
  return scrubbed as ErrorEvent;
}

/**
 * Privacy settings for every Sentry SDK `init`. Spread them last, so no caller can turn them off. No tracing,
 * replays or logs are configured, so only error events are sent.
 */
export const privacyOptions = {
  sendDefaultPii: false,
  beforeSend: scrubEvent,
  beforeBreadcrumb: scrubBreadcrumb,
} as const;
