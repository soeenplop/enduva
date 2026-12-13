/** A strength API call's failure, as the pages handle it (see api.server.ts). */
export type StrengthError =
  | 'signed_out'
  | 'account_changed'
  | 'not_found'
  | 'conflict'
  | 'invalid'
  | 'consent_required'
  /** The portion is more than is left of the dish, or the dish is finished (task 3.9). */
  | 'exceeds_remainder'
  | 'unavailable';
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: StrengthError };
