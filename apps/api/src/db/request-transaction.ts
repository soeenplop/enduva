import {
  type CallHandler,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Database, type Transaction, type VerifiedClaims, withUserTx } from '@enduva/db';
import type { PgTransactionConfig } from 'drizzle-orm/pg-core';
import type { Request } from 'express';
import { defer, lastValueFrom, type Observable } from 'rxjs';

import { assertActiveAccount } from '../auth/account-status.js';
import { DATABASE } from './database.js';

const TRANSACTION = Symbol('enduva.request-transaction');
const OWN_TRANSACTIONS = Symbol('enduva.own-transactions');
const AFTER_COMMIT = Symbol('enduva.after-commit');

/**
 * A handler that calls a slow third party (Apple) gets no request transaction, so it never holds a pooled
 * connection while it waits. It opens its own short ones with `withRequestUser`, each with the same account check.
 */
export const OwnTransactions = () => SetMetadata(OWN_TRANSACTIONS, true);

/** One transaction for the verified user, with the request's session and account check first. */
export function withRequestUser<T>(
  db: Database,
  claims: VerifiedClaims,
  fn: (tx: Transaction) => Promise<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  return withUserTx(
    db,
    claims,
    async (tx) => {
      await assertActiveAccount(tx, claims);
      return fn(tx);
    },
    config,
  );
}

/**
 * The request as the database layer sees it. The auth guard sets `claims` once it has verified the access token
 * against the JWKS; nothing else may set them.
 */
export interface IdentifiedRequest extends Request {
  claims?: VerifiedClaims;
  [TRANSACTION]?: Transaction;
  [AFTER_COMMIT]?: (() => Promise<unknown>)[];
}

/**
 * Runs `fn` once the request's transaction has committed, before the response is sent; never if it rolls back. For
 * side effects outside the database that must not outlive a rollback, such as removing Storage objects. Best effort:
 * a failure is swallowed, so whatever it leaves behind must be cleaned up elsewhere.
 */
export function afterCommit(request: IdentifiedRequest, fn: () => Promise<unknown>): void {
  (request[AFTER_COMMIT] ??= []).push(fn);
}

/**
 * Transaction per request (ADR-0002): a request with verified claims runs its handler inside one `withUserTx`
 * transaction as `enduva_api`, with the claims set transaction-locally, so nothing of it stays on the pooled connection.
 * The session and account check runs first in that transaction and fails the request (401) before the handler runs.
 * The transaction commits before the response is sent and rolls back if the handler throws. Requests without
 * claims (health, public routes) get no transaction.
 */
@Injectable()
export class TransactionInterceptor implements NestInterceptor {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly reflector: Reflector = new Reflector(),
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const own = this.reflector.getAllAndOverride<boolean>(OWN_TRANSACTIONS, [context.getHandler(), context.getClass()]);
    if (own === true) return next.handle();
    const request = context.switchToHttp().getRequest<IdentifiedRequest>();
    const { claims } = request;
    if (claims === undefined) return next.handle();
    return defer(async () => {
      try {
        const result = await withUserTx(this.db, claims, async (tx) => {
          await assertActiveAccount(tx, claims);
          request[TRANSACTION] = tx;
          try {
            return await lastValueFrom(next.handle(), { defaultValue: undefined });
          } finally {
            delete request[TRANSACTION];
          }
        });
        for (const fn of request[AFTER_COMMIT] ?? []) await fn().catch(() => undefined);
        return result;
      } finally {
        delete request[AFTER_COMMIT];
      }
    });
  }
}

/**
 * Handler parameter: the request's transaction. Pass it on to services; never open another connection in a
 * request. Throws (500) on a route without verified claims, which is a bug in that route.
 */
export const RequestTx = createParamDecorator((_data: unknown, context: ExecutionContext): Transaction => {
  const tx = context.switchToHttp().getRequest<IdentifiedRequest>()[TRANSACTION];
  if (tx === undefined) throw new Error('No request transaction: the route has no verified identity');
  return tx;
});
