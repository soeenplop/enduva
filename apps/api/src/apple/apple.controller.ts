import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { type AppleStatus, AppleTokenGrant } from '@enduva/contracts';
import { type Database, type Transaction, withUserTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { Env } from '../config/env.js';
import { assertActiveAccount } from '../auth/account-status.js';
import { authOf } from '../auth/session-check.js';
import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { AppleAuthError, type AppleTokens } from './apple-auth.js';
import type { AppleConfig } from './apple-config.js';
import { encryptToken } from './token-crypto.js';

export const APPLE_CONFIG = Symbol('enduva.apple-config');
export const APPLE_CLIENTS = Symbol('enduva.apple-clients');

export interface AppleClients {
  readonly ios: string;
  readonly web: string;
  readonly webRedirectUri: string;
}

export const appleClients = (env: Env): AppleClients => ({
  ios: env.APPLE_IOS_CLIENT_ID,
  web: env.APPLE_WEB_CLIENT_ID,
  webRedirectUri: env.APPLE_WEB_REDIRECT_URI,
});

/**
 * The `sub` of the account's Apple identity, or null without one, from Supabase Auth's answer to the request's session
 * check (ADR-0010 → Apple tokens). Only after the account check passed, so the verdict was positive.
 */
function appleSubject(request: IdentifiedRequest): string | null {
  const verdict = request.claims === undefined ? undefined : authOf(request.claims)?.verdict;
  if (verdict?.kind !== 'ok') throw new ProblemException('unauthorized');
  return verdict.user.appleSubject;
}

/**
 * Sign in with Apple tokens (task 0.14). The server keeps one refresh token per Apple client ID, encrypted, so that
 * account deletion can revoke the Apple authorization with the client ID it was issued to (TN3194).
 */
@Controller('me/apple')
export class AppleController {
  constructor(
    @Inject(APPLE_CONFIG) private readonly apple: AppleConfig | undefined,
    @Inject(APPLE_CLIENTS) private readonly clients: AppleClients,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<AppleStatus> {
    const { rows } = await tx.execute<{ revocable: boolean }>(
      sql`select exists (select from app.apple_tokens where user_id = app.current_user_id()) as revocable`,
    );
    return { linked: appleSubject(request) !== null, revocable: rows[0]?.revocable === true };
  }

  /**
   * Redeems an authorization code or checks a web refresh token with Apple, then stores the refresh token for the
   * client. No database connection is held while Apple answers (`OwnTransactions`): one short transaction reads the
   * account's Apple subject, Apple is called, and a second one stores the token.
   *
   * Against a concurrent deletion: the storing transaction locks the profile row and only then runs the account check,
   * and the purge locks the same row before it reads the tokens to revoke. So either the token is committed before the
   * purge reads them (and is revoked), or the deletion has committed before the check (and the capture gets `401
   * device_revoked`, storing nothing).
   */
  @Post('tokens')
  @OwnTransactions()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async store(@Body() body: unknown, @Req() request: IdentifiedRequest): Promise<void> {
    const claims = request.claims;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = AppleTokenGrant.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const apple = this.apple;
    if (apple === undefined) throw new ProblemException('apple_unavailable');
    const subject = await withRequestUser(this.db, claims, async () => appleSubject(request));
    if (subject === null) throw new ProblemException('apple_not_linked');
    const { client, authorizationCode, refreshToken } = parsed.data;
    const clientId = this.clients[client];
    let tokens: AppleTokens;
    try {
      tokens =
        refreshToken === undefined
          ? await apple.auth.exchangeCode(
              clientId,
              authorizationCode!,
              client === 'web' ? this.clients.webRedirectUri : undefined,
            )
          : { refreshToken, subject: await apple.auth.checkRefreshToken(clientId, refreshToken) };
    } catch (error) {
      if (error instanceof AppleAuthError) {
        throw new ProblemException(error.invalidGrant ? 'apple_grant_invalid' : 'apple_unavailable');
      }
      throw error;
    }
    if (tokens.subject !== subject) throw new ProblemException('apple_account_mismatch');
    const ciphertext = encryptToken(apple.encryptionKey, claims.sub, clientId, tokens.refreshToken);
    await withUserTx(this.db, claims, async (tx) => {
      await tx.execute(sql`select from app.profiles where user_id = app.current_user_id() for update`);
      await assertActiveAccount(tx, claims);
      await tx.execute(
        sql`insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
            values (app.current_user_id(), ${clientId}, ${ciphertext})
            on conflict (user_id, client_id) do update set refresh_token_ciphertext = excluded.refresh_token_ciphertext`,
      );
    });
  }
}
