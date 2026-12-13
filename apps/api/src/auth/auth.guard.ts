import { type CanActivate, type ExecutionContext, Inject, Injectable, Logger, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Database, type VerifiedClaims, withUserTx } from '@enduva/db';

import { lockAccountStatus } from '../account-deletion/purge.js';
import { DATABASE } from '../db/database.js';
import type { IdentifiedRequest } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { pruneEndedSessions } from './revocation-mirror.js';
import { rememberAuth, type SessionCheck } from './session-check.js';
import type { SupabaseAuth } from './supabase-auth.js';
import { type AccessClaims, AuthUnavailableError, InvalidTokenError, TokenVerifier } from './token-verifier.js';

export const SESSION_CHECK = Symbol('enduva.session-check');
export const SUPABASE_AUTH = Symbol('enduva.supabase-auth');

const PUBLIC = 'enduva.public';

/** Marks a controller or handler as reachable without an access token (health). Everything else requires one. */
export const Public = () => SetMetadata(PUBLIC, true);

/** `Bearer <token>`, scheme case-insensitive (RFC 9110), exactly one space-free token. */
const bearerPattern = /^Bearer ([^\s]+)$/i;

/** The request's bearer token, or undefined unless there is exactly one well-formed Authorization field. */
export function bearerToken(request: IdentifiedRequest): string | undefined {
  // `headers` keeps only the first of repeated Authorization fields; ambiguous credentials are rejected instead.
  const fields = request.headersDistinct.authorization ?? [];
  return fields.length === 1 ? bearerPattern.exec(fields[0] ?? '')?.[1] : undefined;
}

/**
 * Global guard: every route needs a valid Supabase access token unless it is `@Public()`. A verified token's claims
 * go on the request, with the session's verdict from Supabase Auth (cached, ADR-0010 → Session check), and the
 * transaction interceptor then runs the handler in `withUserTx` after checking the session and account: our own
 * revocations first, then that verdict. Every rejection here is the same bare `401 unauthorized`: the reason is
 * neither sent nor logged, and neither is the token.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(TokenVerifier) private readonly verifier: TokenVerifier,
    @Inject(SESSION_CHECK) private readonly sessions: SessionCheck,
    @Inject(SUPABASE_AUTH) private readonly auth: SupabaseAuth | undefined,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return false;
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [context.getHandler(), context.getClass()]) === true)
      return true;
    const request = context.switchToHttp().getRequest<IdentifiedRequest>();
    const token = bearerToken(request);
    try {
      if (token === undefined) throw new InvalidTokenError();
      const claims = await this.verifier.verify(token);
      await this.checkSession(claims, token);
      request.claims = claims;
      return true;
    } catch (error) {
      if (error instanceof AuthUnavailableError) {
        this.logger.error('access token signing keys unavailable');
        throw new ProblemException('auth_unavailable');
      }
      throw new ProblemException('unauthorized');
    }
  }

  /**
   * Asks Supabase Auth about the session (cached) and remembers the verdict for the account check, which applies it
   * after our own revocations. A session our API ended gets another attempt at ending it at Auth from there.
   */
  async checkSession(claims: AccessClaims, token: string): Promise<void> {
    const verdict = await this.sessions.check(claims, token);
    const auth = this.auth;
    rememberAuth(claims, {
      verdict,
      ...(auth === undefined ? {} : { endAtAuth: () => endSessionAtAuth(auth, this.db, claims, token) }),
    });
  }
}

/**
 * Ends a session our API ended itself (revoke-all) at Auth with its own token, then drops it from the Auth revocation
 * mirror under the account lock, only once Auth confirmed the end (`SupabaseAuth.logout`). Best effort: otherwise the
 * mirror entry stays (a restore re-applies it), and the next refused request with a token of that session tries again.
 */
export async function endSessionAtAuth(
  auth: SupabaseAuth,
  db: Database,
  claims: VerifiedClaims,
  token: string,
): Promise<void> {
  const sessionId = claims['session_id'];
  if (typeof sessionId !== 'string') return;
  try {
    if (!(await auth.logout(token))) return;
    await withUserTx(db, claims, async (tx) => {
      await lockAccountStatus(tx, 'exclusive');
      await pruneEndedSessions(auth, claims.sub, [sessionId]);
    });
  } catch {
    // Retried on the next refused request of this session.
  }
}
