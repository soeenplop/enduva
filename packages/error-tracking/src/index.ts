// Privacy scrubber for error events (0.12e, 06-deployment → Observability). Every JS client and server passes
// `privacyOptions` to its Sentry SDK, so nothing leaves the process that could carry health data or secrets.
//
// It works by allowlist: an event keeps only the fields listed here, so a field a future SDK adds is dropped,
// not sent. Free text never passes: exception values and messages (including linked `cause` errors) become a fixed
// placeholder, because any message can echo request input, e.g. a database error with its bound parameters.
// What stays is enough to group and debug an error: the exception type, the stack frames (without local
// variables), the request method and path, the route, the request ID and a pseudonymous user ID (our internal
// user ID, never an email), plus `ip_address: null` so the SDK never asks the server to fill in the client IP.
import type { Breadcrumb, ErrorEvent, Event, Exception, StackFrame, User } from '@sentry/core';

export const FILTERED = '[Filtered]';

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

/** Tags our own code sets, all with values we control (service name, route pattern, request ID). */
const tagFields = new Set(['service', 'route', 'request_id']);

/** Stack frame fields: where the code is, never what it was working with (`vars`). */
const frameFields = [
  'filename',
  'abs_path',
  'module',
  'function',
  'lineno',
  'colno',
  'in_app',
  'platform',
  'context_line',
  'pre_context',
  'post_context',
] as const;

/** Breadcrumb `data` keys that pass; URLs among them lose their query string and fragment. */
const breadcrumbDataFields = new Set(['method', 'status_code', 'url', 'from', 'to']);
const urlFields = new Set(['url', 'from', 'to']);

/** Copies the listed fields that are set. */
function pick<T extends object>(source: T, fields: Iterable<keyof T>): Partial<T> {
  const picked: Partial<T> = {};
  for (const field of fields) if (source[field] !== undefined) picked[field] = source[field];
  return picked;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const REDACTED = '[redacted]';

/** A path segment as the router sees it: percent-decoded (malformed sequences stay as they are) and lowercased. */
function routerSegment(segment: string): string {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // A malformed escape: the router cannot decode it either, so compare the raw text.
  }
  return decoded.toLowerCase();
}

/**
 * The bearer token of a public share link (`/s/<token>` on the web, `/v1/shares/<token>` on the API) is redacted
 * the way the router matches it: case-insensitively and after percent-decoding, so `/S/<token>` or `/%73/<token>`
 * lose their token too. The whole original segment that holds the token is replaced. Route templates
 * (`/s/$token`, `/v1/shares/:token`) stay readable.
 */
function redactShareTokens(path: string): string {
  const segments = path.split('/');
  // Decoded parts with the index of the original segment they came from; an encoded `/` splits a segment.
  const parts = segments.flatMap((segment, index) =>
    routerSegment(segment)
      .split('/')
      .filter((part) => part !== '')
      .map((part) => ({ part, index })),
  );
  const redact = new Set<number>();
  parts.forEach(({ part }, i) => {
    const token =
      part === 's' ? parts[i + 1] : part === 'v1' && parts[i + 1]?.part === 'shares' ? parts[i + 2] : undefined;
    if (token !== undefined && !/^[:$]/.test(token.part)) redact.add(token.index);
  });
  return segments.map((segment, index) => (redact.has(index) ? REDACTED : segment)).join('/');
}

/**
 * Whether a pathname is a public share page (`/s` or `/s/<token>`), matched like the router: case-insensitively
 * and percent-decoded. Such pages must never look up the signed-in viewer.
 */
export function isPublicSharePath(pathname: string): boolean {
  const first = pathname
    .split('/')
    .flatMap((segment) => routerSegment(segment).split('/'))
    .find((part) => part !== '');
  return first === 's';
}

/**
 * A URL or path without credentials, query string and fragment, with UUIDs replaced by `:id` (e.g. the Auth Admin
 * URL of a deleted account must not outlive it in a breadcrumb) and share tokens by `[redacted]` (a working link).
 */
export function scrubUrl(value: string): string {
  const url = value.replace(/[?#].*$/s, '').replace(/(\/\/)[^/@]+@/, '$1');
  const origin = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(url)?.[0] ?? '';
  return (origin + redactShareTokens(url.slice(origin.length))).replace(UUID, ':id');
}

function scrubUser(user: User | undefined): User {
  const id = user?.id;
  // Only our internal IDs (UUIDs, numbers); anything else may be an email or name.
  const pseudonymous = typeof id === 'number' || (typeof id === 'string' && /^[\w-]+$/.test(id));
  return pseudonymous ? { id, ip_address: null } : { ip_address: null };
}

function scrubException(exception: Exception): Exception {
  const scrubbed: Exception = pick(exception, ['type', 'module', 'thread_id']);
  if (exception.value !== undefined) scrubbed.value = FILTERED;
  // `mechanism.data` can name handlers and arguments; the rest describes how the error was caught.
  if (exception.mechanism !== undefined) {
    const { data: _data, ...mechanism } = exception.mechanism;
    scrubbed.mechanism = mechanism;
  }
  const frames = exception.stacktrace?.frames;
  if (frames !== undefined)
    scrubbed.stacktrace = { frames: frames.map((frame): StackFrame => pick(frame, frameFields)) };
  return scrubbed;
}

/**
 * `beforeBreadcrumb`: console breadcrumbs are dropped; the others keep type, level, category and timestamp, and of
 * their data only method, status and URLs without query string. The free-text `message` never passes.
 */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  // Console output can contain anything the code logged.
  if (breadcrumb.category === 'console') return null;
  const scrubbed: Breadcrumb = pick(breadcrumb, ['type', 'level', 'category', 'timestamp']);
  if (breadcrumb.data !== undefined) {
    const kept = Object.entries(breadcrumb.data)
      .filter(([key, value]) => breadcrumbDataFields.has(key) && ['string', 'number'].includes(typeof value))
      .map(([key, value]) => [key, urlFields.has(key) && typeof value === 'string' ? scrubUrl(value) : value]);
    if (kept.length > 0) scrubbed.data = Object.fromEntries(kept);
  }
  return scrubbed;
}

/** `beforeSend`: the event reduced to the allowlisted fields, without any free text. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const scrubbed: Event = pick(event, eventFields);
  scrubbed.user = scrubUser(event.user);
  if (event.message !== undefined || event.logentry !== undefined) scrubbed.message = FILTERED;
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
    scrubbed.tags = Object.fromEntries(Object.entries(event.tags).filter(([key]) => tagFields.has(key)));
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
