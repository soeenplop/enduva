import * as z from 'zod';

/**
 * Stable error codes and their HTTP status. Clients translate the code, so a code is never renamed or reused
 * (02-architecture → API design). Add new codes here.
 */
export const problemStatus = {
  bad_request: 400,
  unauthorized: 401,
  /** The token's device was revoked: the client wipes its local account data (02-architecture → Watch). */
  device_revoked: 401,
  /** Apple refused the authorization code or refresh token: invalid, expired, spent or another client's. */
  apple_grant_invalid: 400,
  /** Hevy refused the API key: revoked, mistyped, or the account has no Hevy Pro. */
  hevy_key_invalid: 400,
  /** The Turnstile token was missing, invalid, expired or already used: solve the challenge again. */
  captcha_failed: 400,
  /** The Watch link code is unknown, used, expired or its account inactive: ask the iPhone for a new one. */
  link_code_invalid: 400,
  forbidden: 403,
  /** The request processes health data, but the user has no active `health_data` consent (task 0.13a). */
  consent_required: 403,
  /** The request sends data to the AI provider, but the user has no active consent for that AI feature. */
  ai_consent_required: 403,
  not_found: 404,
  method_not_allowed: 405,
  /** The client took too long to send the request body (stream uploads). */
  request_timeout: 408,
  /** The account has no Sign in with Apple identity. */
  apple_not_linked: 409,
  /** The Apple token belongs to another Apple ID than the account's. */
  apple_account_mismatch: 409,
  /** A consent grant names a text version that is no longer current: show the current text, then retry. */
  consent_version_outdated: 409,
  /** The user already has the maximum number of privacy zones. */
  privacy_zone_limit: 409,
  /** The account already has the maximum number of active Watches: revoke one first. */
  device_limit: 409,
  /** The account isn't connected to Hevy: connect it first. */
  hevy_not_connected: 409,
  /** The user has more routines in Hevy than one import reads (1,000): nothing was imported. */
  hevy_routine_limit: 409,
  /** The user already has this, e.g. a favourite of the same food. */
  already_exists: 409,
  /** The plan already has the maximum number of sessions (1,000). */
  planned_session_limit: 409,
  /** The planned session is linked to an activity or workout: remove the link (`DELETE …/completion`) first. */
  planned_session_completed: 409,
  /** The plan isn't `active`, or today is outside its range: there is no week to adapt. */
  plan_not_active: 409,
  /** The AI food recognition has no open questions to answer: not `ready`, answered already, or none asked. */
  recognition_not_answerable: 409,
  /** The portion is more than is left of the dish, or the dish is finished (task 3.9). */
  dish_portion_exceeds_remainder: 409,
  /** The object changed after the coach's change, so undoing it would overwrite that: undo the later change first. */
  coach_change_conflict: 409,
  /** The sync cursor may have missed purged deletes or hidden health data after a consent re-grant: fetch a snapshot (full resync), then pull from its cursor. */
  sync_cursor_expired: 410,
  /** `If-Match` names an outdated version: reload, then retry. */
  precondition_failed: 412,
  payload_too_large: 413,
  unsupported_media_type: 415,
  /** The write needs `If-Match` with the resource's ETag. */
  precondition_required: 428,
  rate_limited: 429,
  /** The user's AI quota for today is used up. */
  ai_quota_exceeded: 429,
  internal_error: 500,
  database_unavailable: 503,
  /** Sign in with Apple isn't configured on the server, or Apple can't be reached. */
  apple_unavailable: 503,
  /** The signing keys (JWKS) can't be fetched, so no token can be verified. */
  auth_unavailable: 503,
  /** File storage can't be reached (or isn't configured), so no file can be served. */
  storage_unavailable: 503,
  /** The privacy event log can't be reached (or isn't configured), so no deletion or consent change is recorded. */
  privacy_log_unavailable: 503,
  /** The contact form can't deliver right now (not configured, or the mail provider failed): write an email instead. */
  contact_unavailable: 503,
  /** AI is switched off on the server (no provider configured). */
  ai_unavailable: 503,
  /** The AI model gave no usable answer (twice): try again. */
  ai_output_invalid: 503,
  /** The Hevy sync isn't configured on the server, or Hevy can't be reached or limits us: try again later. */
  hevy_unavailable: 503,
  /** The Watch's session can't be created: Auth isn't configured on the server or can't be reached. */
  device_link_unavailable: 503,
  /** Open Food Facts can't be reached (or is busy) and the barcode isn't in the catalog yet: try again later. */
  food_source_unavailable: 503,
} as const satisfies Record<string, number>;

export type ProblemCode = keyof typeof problemStatus;

export const problemCodes = Object.keys(problemStatus) as ProblemCode[];

export const isProblemCode = (code: unknown): code is ProblemCode =>
  typeof code === 'string' && Object.hasOwn(problemStatus, code);

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * RFC 9457 problem details, as every error is answered. `code` is a plain string on the wire, not an enum: a client
 * built before a code was added must still decode the body (and fall back to a generic message).
 */
export const Problem = z
  .object({
    type: z.string().meta({ description: '`about:blank`: `title` is the status phrase and `code` tells errors apart' }),
    title: z.string(),
    status: z.int().min(400).max(599),
    code: z.string().meta({ description: `Stable error code: ${problemCodes.join(', ')}` }),
    detail: z.string().optional(),
  })
  .meta({ id: 'Problem' });

export type Problem = z.output<typeof Problem>;
