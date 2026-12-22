import type { VerifiedClaims } from '@enduva/db';

import type { AuthUser, SupabaseAuth, UserCheck } from './supabase-auth.js';

/** What Supabase Auth says about a request's session (ADR-0010 → Session check). */
export type AuthVerdict =
  | { readonly kind: 'ok'; readonly user: AuthUser }
  | { readonly kind: 'denied' }
  | { readonly kind: 'unavailable' };

/** What the account check needs to know about the request beyond its claims. */
export interface RequestAuth {
  readonly verdict: AuthVerdict;
  /** Tries again to end the session at Auth (a session our API ended itself). Best effort, never throws. */
  readonly endAtAuth?: () => Promise<void>;
}

const requestAuth = new WeakMap<VerifiedClaims, RequestAuth>();

/** Remembers the Auth verdict for these verified claims, for `assertActiveAccount` in the request's transaction. */
export function rememberAuth(claims: VerifiedClaims, auth: RequestAuth): void {
  requestAuth.set(claims, auth);
}

/** The Auth verdict remembered for these claims; none means no check ran, which fails closed. */
export function authOf(claims: VerifiedClaims): RequestAuth | undefined {
  return requestAuth.get(claims);
}

export interface SessionCheckOptions {
  /** How long a positive answer is used without asking Auth again. */
  readonly ttlMs?: number;
  /** How old a positive answer may be and still be used while Auth is unavailable. */
  readonly staleMs?: number;
  readonly maxEntries?: number;
  readonly now?: () => number;
  /** An answer Auth shouldn't give (another status, an unreadable body). Reported, never trusted. */
  readonly onUnexpected?: (status: number) => void;
  /** Auth was unavailable for this call (`429` included). */
  readonly onUnavailable?: () => void;
  /**
   * Refuses every user Auth created before this time (epoch ms), as if Auth had denied the session: the cutover's
   * guard against sessions from before the switch (ADR-0010 → Cutover, `AUTH_USERS_CREATED_AFTER`).
   */
  readonly usersCreatedAfter?: number;
}

interface Positive {
  readonly sub: string;
  readonly user: AuthUser;
  readonly checkedAt: number;
}

/**
 * The cached check of a session at Supabase Auth (ADR-0010 → Session check): `GET /auth/v1/user` with the request's
 * own token, cached per `session_id` and bound to `sub`.
 *
 * - A positive answer is used for 30 seconds without asking again.
 * - A definitive denial evicts the positive and is remembered until the token's `exp`, so a later outage can't bring
 *   the session back.
 * - While Auth is unavailable (network, timeout, `5xx`, `429`) a positive up to 5 minutes old is used; without one,
 *   the verdict is `unavailable` (503). Any other answer is `unavailable` too and is reported, and never counts as a
 *   positive.
 *
 * In process: the API runs as one instance; a second one would just ask Auth more often.
 */
export class SessionCheck {
  private readonly positives = new Map<string, Positive>();
  private readonly denials = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly staleMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(
    private readonly auth: Pick<SupabaseAuth, 'checkUser'> | undefined,
    private readonly options: SessionCheckOptions = {},
  ) {
    this.ttlMs = options.ttlMs ?? 30_000;
    this.staleMs = options.staleMs ?? 300_000;
    this.maxEntries = options.maxEntries ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  async check(claims: { sub: string; session_id: string; exp: number }, accessToken: string): Promise<AuthVerdict> {
    if (this.auth === undefined) return { kind: 'unavailable' };
    const sessionId = claims.session_id;
    const now = this.now();
    const deniedUntil = this.denials.get(sessionId);
    if (deniedUntil !== undefined) {
      if (deniedUntil > now) return { kind: 'denied' };
      this.denials.delete(sessionId);
    }
    const cached = this.positives.get(sessionId);
    const positive = cached?.sub === claims.sub ? cached : undefined;
    if (positive !== undefined && now - positive.checkedAt < this.ttlMs) return { kind: 'ok', user: positive.user };

    const answer: UserCheck = await this.auth.checkUser(accessToken);
    // A concurrent check may have been denied while this one waited: a denial wins over any answer that comes later.
    if (answer.kind !== 'denied' && (this.denials.get(sessionId) ?? 0) > this.now()) return { kind: 'denied' };
    switch (answer.kind) {
      case 'ok':
        if (answer.user.id !== claims.sub || this.createdTooEarly(answer.user)) return this.deny(sessionId, claims.exp);
        this.remember(sessionId, { sub: claims.sub, user: answer.user, checkedAt: this.now() });
        return { kind: 'ok', user: answer.user };
      case 'denied':
        return this.deny(sessionId, claims.exp);
      case 'unavailable': {
        this.options.onUnavailable?.();
        // The positive as it is now, not as it was before the call (a denial evicts it).
        const current = this.positives.get(sessionId);
        if (current?.sub === claims.sub && this.now() - current.checkedAt < this.staleMs)
          return { kind: 'ok', user: current.user };
        return { kind: 'unavailable' };
      }
      case 'unexpected':
        this.options.onUnexpected?.(answer.status);
        return { kind: 'unavailable' };
    }
  }

  private createdTooEarly(user: AuthUser): boolean {
    const after = this.options.usersCreatedAfter;
    return after !== undefined && (user.createdAt === null || user.createdAt <= after);
  }

  private deny(sessionId: string, exp: number): AuthVerdict {
    this.positives.delete(sessionId);
    if (this.denials.size >= this.maxEntries) this.denials.delete(this.denials.keys().next().value!);
    this.denials.set(sessionId, exp * 1000);
    return { kind: 'denied' };
  }

  private remember(sessionId: string, positive: Positive): void {
    this.positives.delete(sessionId);
    if (this.positives.size >= this.maxEntries) this.positives.delete(this.positives.keys().next().value!);
    this.positives.set(sessionId, positive);
  }
}
