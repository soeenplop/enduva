import { Body, Controller, Get, Header, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { type AppleStatus, AppleTokenGrant } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import type { Env } from '../config/env.js';
import { type IdentifiedRequest, RequestTx } from '../db/request-transaction.js';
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

async function appleSubject(tx: Transaction): Promise<string | null> {
  const { rows } = await tx.execute<{ sub: string | null }>(sql`select app.apple_subject() as sub`);
  return rows[0]?.sub ?? null;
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
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(@RequestTx() tx: Transaction): Promise<AppleStatus> {
    const { rows } = await tx.execute<{ revocable: boolean }>(
      sql`select exists (select from app.apple_tokens where user_id = app.current_user_id()) as revocable`,
    );
    return { linked: (await appleSubject(tx)) !== null, revocable: rows[0]?.revocable === true };
  }

  /**
   * Redeems an authorization code or checks a web refresh token with Apple, then stores the refresh token for the
   * client. Apple is called inside the request transaction; the call is short and rare (sign-in, deletion).
   */
  @Post('tokens')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async store(@RequestTx() tx: Transaction, @Body() body: unknown, @Req() request: IdentifiedRequest): Promise<void> {
    const parsed = AppleTokenGrant.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    if (this.apple === undefined) throw new ProblemException('apple_unavailable');
    const subject = await appleSubject(tx);
    if (subject === null) throw new ProblemException('apple_not_linked');
    const { client, authorizationCode, refreshToken } = parsed.data;
    const clientId = this.clients[client];
    let tokens: AppleTokens;
    try {
      tokens =
        refreshToken === undefined
          ? await this.apple.auth.exchangeCode(
              clientId,
              authorizationCode!,
              client === 'web' ? this.clients.webRedirectUri : undefined,
            )
          : { refreshToken, subject: await this.apple.auth.checkRefreshToken(clientId, refreshToken) };
    } catch (error) {
      if (error instanceof AppleAuthError) {
        throw new ProblemException(error.invalidGrant ? 'apple_grant_invalid' : 'apple_unavailable');
      }
      throw error;
    }
    if (tokens.subject !== subject) throw new ProblemException('apple_account_mismatch');
    const userId = request.claims!.sub;
    const ciphertext = encryptToken(this.apple.encryptionKey, userId, clientId, tokens.refreshToken);
    await tx.execute(
      sql`insert into app.apple_tokens (user_id, client_id, refresh_token_ciphertext)
          values (app.current_user_id(), ${clientId}, ${ciphertext})
          on conflict (user_id, client_id) do update set refresh_token_ciphertext = excluded.refresh_token_ciphertext`,
    );
  }
}
