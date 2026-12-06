import { createHash, randomBytes } from 'node:crypto';

import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import {
  type Device,
  DEVICE_MAX_WATCHES,
  DeviceExchange,
  type DeviceLink,
  type DeviceList,
  type DeviceSession,
} from '@enduva/contracts';
import { type Database, type Transaction, withPublicApiTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { lockAccountStatus } from '../account-deletion/purge.js';
import { Public } from '../auth/auth.guard.js';
import { TokenVerifier } from '../auth/token-verifier.js';
import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, RequestTx, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import type { SessionMinter } from './session-minter.js';

export const SESSION_MINTER = Symbol('enduva.session-minter');

/** Per client IP and minute: codes are unguessable, so this only bounds the load (and Auth's verifications). */
export const DEVICE_LINK_LIMIT = 10;
export const DEVICE_EXCHANGE_LIMIT = 10;

const LINK_CODE_BYTES = 32;

const sha256 = (code: string) => createHash('sha256').update(code).digest('hex');

const sessionOf = (request: IdentifiedRequest): string => {
  const sessionId = request.claims?.['session_id'];
  if (typeof sessionId !== 'string') throw new ProblemException('unauthorized');
  return sessionId;
};

/**
 * Serialises creating codes, registering Watches and revoking devices per account until the transaction ends
 * (ADR-0005 → Link code): no two pending codes, no code slipping past a revoke-all, no Watch past the limit.
 */
async function lockAccountDevices(tx: Transaction): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('app.devices:' || app.current_user_id()::text, 0))`,
  );
}

async function activeWatches(tx: Transaction): Promise<number> {
  const { rows } = await tx.execute<{ count: number }>(
    sql`select count(*)::int as count from app.devices where kind = 'watch' and revoked_at is null`,
  );
  return rows[0]?.count ?? 0;
}

interface DeviceRow extends Record<string, unknown> {
  readonly id: string;
  readonly kind: Device['kind'];
  readonly name: string | null;
  readonly current: boolean;
  readonly created_at: Date;
  readonly last_seen_at: Date | null;
}

interface ConsumedLink extends Record<string, unknown> {
  readonly linkId: string;
  readonly userId: string;
  readonly email: string;
}

/**
 * The Watch device session (task 2.8a, ADR-0005): the iPhone creates a single-use link code, the Watch exchanges it
 * for its own Supabase session, registered as a device, and devices are listed and revoked. Codes and tokens are
 * never logged, and every response is `no-store`.
 */
@Controller('devices')
export class DevicesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(TokenVerifier) private readonly verifier: TokenVerifier,
    @Inject(SESSION_MINTER) private readonly minter: SessionMinter | undefined,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<DeviceList> {
    const { rows } = await tx.execute<DeviceRow>(
      sql`select id, kind, name, auth_session_id = ${sessionOf(request)}::uuid as current, created_at, last_seen_at
          from app.devices where revoked_at is null order by created_at desc, id`,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        name: row.name,
        current: row.current,
        createdAt: new Date(row.created_at).toISOString(),
        lastSeenAt: row.last_seen_at === null ? null : new Date(row.last_seen_at).toISOString(),
      })),
    };
  }

  /**
   * Revokes one device: its session gets `401 device_revoked` from the commit on, and the database ends it at Auth in
   * the same transaction, so its refresh token is refused too (device_links_security migration).
   */
  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revoke(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    await lockAccountDevices(tx);
    const { rows } = await tx.execute(
      sql`update app.devices set revoked_at = now() where id = ${id} and revoked_at is null returning id`,
    );
    if (rows.length === 0) throw new ProblemException('not_found');
  }

  /**
   * The iPhone's sign-out (ADR-0005 → Revocation): deletes pending link codes first, revokes every other active device
   * (the database ends their sessions at Auth), and ends the calling session at Auth too, all in one transaction.
   * Serialised with code creation and registration per account, so a registration either commits first (and its
   * device is revoked here) or finds no code and fails. From the commit on, the calling session can't create a code,
   * and one it created concurrently can't be registered, so nothing links before the iPhone's own Auth logout.
   */
  @Post('revoke-all')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async revokeAll(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<void> {
    await lockAccountDevices(tx);
    await tx.execute(sql`delete from app.device_links`);
    await tx.execute(
      sql`update app.devices set revoked_at = now()
          where revoked_at is null and auth_session_id <> ${sessionOf(request)}::uuid`,
    );
    await tx.execute(sql`select app.end_current_session()`);
  }

  /**
   * A new link code for the Watch, replacing the account's earlier ones. Not from a Watch session, and not past the
   * Watch limit. The database sets the two-minute expiry; the code is bound to the requesting session and only
   * redeems while that session exists at Auth.
   */
  @Post('link')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: DEVICE_LINK_LIMIT, ttl: seconds(60) } })
  async link(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<DeviceLink> {
    const session = sessionOf(request);
    await lockAccountDevices(tx);
    const { rows: watch } = await tx.execute(
      sql`select from app.devices where auth_session_id = ${session}::uuid and kind = 'watch'`,
    );
    if (watch.length > 0) throw new ProblemException('forbidden');
    if ((await activeWatches(tx)) >= DEVICE_MAX_WATCHES) throw new ProblemException('device_limit');
    await tx.execute(sql`delete from app.device_links`);
    const code = randomBytes(LINK_CODE_BYTES).toString('base64url');
    const { rows } = await tx.execute<{ expires_at: Date }>(
      sql`insert into app.device_links (user_id, auth_session_id, code_hash)
          values (app.current_user_id(), ${session}::uuid, ${sha256(code)})
          returning expires_at`,
    );
    return { code, expiresAt: new Date(rows[0]!.expires_at).toISOString() };
  }

  /**
   * Exchanges a link code for the Watch's own session (ADR-0005 → Minting): consume the code, mint a session at Auth,
   * verify its access token like any other, and register it as a Watch of the code's account (with the session and
   * account check first). Registration re-checks, under the account's locks, that the iPhone session that created the
   * code still exists and the account is active and not being deleted. If anything fails after the mint, the new
   * session is ended at Auth again.
   */
  @Public()
  @Post('exchange')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: DEVICE_EXCHANGE_LIMIT, ttl: seconds(60) } })
  async exchange(@Body() body: unknown): Promise<DeviceSession> {
    const parsed = DeviceExchange.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const minter = this.minter;
    if (minter === undefined) throw new ProblemException('device_link_unavailable');
    const hash = sha256(parsed.data.code);
    const link = await withPublicApiTx(this.db, async (tx) => {
      const { rows } = await tx.execute<{ link: ConsumedLink | null }>(
        sql`select app.consume_device_link(${hash}) as link`,
      );
      return rows[0]?.link ?? null;
    });
    if (link === null) throw new ProblemException('link_code_invalid');

    const minted = await minter.mint(link.email).catch(() => {
      throw new ProblemException('device_link_unavailable');
    });
    try {
      const claims = await this.verifier.verify(minted.accessToken).catch(() => {
        throw new ProblemException('device_link_unavailable');
      });
      if (claims.sub !== link.userId) throw new ProblemException('device_link_unavailable');
      const deviceId = await withRequestUser(this.db, claims, async (tx) => {
        // Account status first (lock order of src/account-deletion/purge.ts): a deletion request either committed
        // before, and the issuer check below sees it, or waits for this registration and then revokes the Watch.
        await lockAccountStatus(tx, 'shared');
        await lockAccountDevices(tx);
        const { rows: used } = await tx.execute<{ auth_session_id: string }>(
          sql`delete from app.device_links where id = ${link.linkId} and consumed_at is not null
              returning auth_session_id`,
        );
        // Signed out (or a newer code) since the consume: the code is gone, so this Watch isn't registered.
        if (used.length === 0) throw new ProblemException('link_code_invalid');
        // The issuing iPhone session ended at Auth while the session was minted, or the account was deleted meanwhile.
        // Locks that session's row, so its logout waits for this commit (device_link_registration migration).
        const { rows: issuer } = await tx.execute<{ active: boolean }>(
          sql`select app.lock_device_link_issuer(${used[0]!.auth_session_id}::uuid) as active`,
        );
        if (issuer[0]?.active !== true) throw new ProblemException('link_code_invalid');
        if ((await activeWatches(tx)) >= DEVICE_MAX_WATCHES) throw new ProblemException('device_limit');
        const { rows } = await tx.execute<{ id: string }>(
          sql`insert into app.devices (user_id, kind, name, auth_session_id, last_seen_at)
              values (app.current_user_id(), 'watch', ${parsed.data.name ?? null}, ${claims.session_id}, now())
              returning id`,
        );
        return rows[0]!.id;
      });
      return {
        deviceId,
        accessToken: minted.accessToken,
        refreshToken: minted.refreshToken,
        expiresAt: minted.expiresAt.toISOString(),
      };
    } catch (error) {
      await minter.end(minted.accessToken);
      throw error;
    }
  }
}
