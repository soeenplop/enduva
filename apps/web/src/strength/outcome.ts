/** A strength API call's failure, as the pages handle it (see api.server.ts). */
export type StrengthError = 'signed_out' | 'account_changed' | 'not_found' | 'conflict' | 'invalid' | 'unavailable';
export type Outcome<T> = { ok: true; data: T } | { ok: false; error: StrengthError };
