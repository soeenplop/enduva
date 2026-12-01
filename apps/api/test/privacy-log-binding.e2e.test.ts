// The main database's binding to its privacy event log (task G1.3, ADR-0007) against the LOCAL Supabase stack: no
// privacy write before the binding exists, and the explicit bind binds once and refuses any other log. Each case runs
// in a transaction that is rolled back, so the shared local binding stays as it is.
import { randomUUID } from 'node:crypto';

import { createDatabase, type Database, type Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bindInstance,
  PrivacyLogMismatchError,
  PrivacyLogUnboundError,
  requireBinding,
} from '../src/privacy-log/binding.js';
import { localAuth } from './local-supabase.js';

const running = localAuth() !== undefined;
if (!running) console.warn('[skipped] local Supabase is not running: the binding tests need `db:start`');

const ADMIN_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

class RolledBack extends Error {}

describe.skipIf(!running)('privacy event log binding (e2e, local Supabase)', () => {
  let admin: Database;
  beforeAll(() => {
    admin = createDatabase({ connectionString: ADMIN_URL, max: 1 });
  });
  afterAll(async () => {
    await admin?.$client.end();
  });

  /**
   * Runs `fn` in a transaction on a database without a binding, then rolls everything back. As the admin: the runtime
   * roles' grants on the binding are pinned by the catalog test (packages/db).
   */
  async function unbound<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    let result: { value: T } | undefined;
    await admin
      .transaction(async (tx) => {
        await tx.execute(sql`delete from app.privacy_log_binding`);
        result = { value: await fn(tx) };
        throw new RolledBack();
      })
      .catch((error: unknown) => {
        if (!(error instanceof RolledBack)) throw error;
      });
    return result!.value;
  }

  it('refuses privacy writes while the database is not bound to a log', async () => {
    const outcome = await unbound((tx) =>
      requireBinding(tx).then(
        () => 'bound',
        (error: unknown) => (error instanceof PrivacyLogUnboundError ? 'unbound' : String(error)),
      ),
    );
    expect(outcome).toBe('unbound');
  });

  it('binds explicitly once, and refuses another log afterwards', async () => {
    const [first, other] = [randomUUID(), randomUUID()];
    const outcome = await unbound(async (tx) => {
      await bindInstance(tx, first);
      await bindInstance(tx, first);
      const again = await bindInstance(tx, other).then(
        () => 'bound',
        (error: unknown) => (error instanceof PrivacyLogMismatchError ? 'mismatch' : String(error)),
      );
      return { bound: await requireBinding(tx), again };
    });
    expect(outcome).toEqual({ bound: first, again: 'mismatch' });
  });
});
