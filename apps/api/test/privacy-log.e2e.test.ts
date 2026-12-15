// Privacy event log (task G1.3, ADR-0007, ADR-0010 → Privacy log) in the schema `privacy_log` of the local database:
// an event is stored once per ID, comes back in log order (also past a page), commits or rolls back with the
// transaction that records it, and a malformed event is refused before it is written. That neither runtime role nor
// the owner can change history is covered by packages/db (test/integration/catalog.test.ts).
import { randomUUID } from 'node:crypto';

import { createDatabase, type Database } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordPrivacyEvent } from '../src/privacy-log/log.js';
import { ADMIN_URL, localAuth, WORKER_URL } from './local-supabase.js';
import { appendEvent, loggedEvents } from './privacy-log-fixtures.js';

const running = localAuth() !== undefined;
if (!running) console.warn('[skipped] local stack is not running: the privacy log tests need `db:start`');

describe.skipIf(!running)('privacy event log', () => {
  let admin: Database;
  let worker: Database;

  beforeAll(() => {
    admin = createDatabase({ connectionString: ADMIN_URL, max: 2 });
    worker = createDatabase({ connectionString: WORKER_URL, max: 2 });
  });

  afterAll(async () => {
    await Promise.all([admin?.$client.end(), worker?.$client.end()]);
  });

  it('stores each event once, in log order, and reads it back', async () => {
    const userId = randomUUID();
    const id = randomUUID();
    // Two processes writing the same event at once store it once.
    await Promise.all([
      appendEvent(worker, { type: 'account_deletion', userId }, id),
      appendEvent(worker, { type: 'account_deletion', userId }, id),
    ]);
    await appendEvent(worker, {
      type: 'consent_change',
      userId,
      purpose: 'health_data',
      granted: false,
      consentVersion: null,
      source: 'web',
    });
    await appendEvent(worker, { type: 'health_data_purge', userId, before: '2026-11-30T10:00:00.000Z' });

    const events = await loggedEvents(worker, userId);
    expect(events.map((event) => event.type)).toEqual(['account_deletion', 'consent_change', 'health_data_purge']);
    expect(events[1]).toMatchObject({ purpose: 'health_data', granted: false, consentVersion: null, source: 'web' });
    expect(events[2]).toMatchObject({ before: '2026-11-30T10:00:00.000Z' });
    expect(events[0]!.recordedAtText <= events[1]!.recordedAtText).toBe(true);
  });

  it('reads past a page boundary', async () => {
    const userId = randomUUID();
    await appendEvent(worker, { type: 'account_deletion', userId });
    await admin.execute(
      sql`insert into privacy_log.events (id, type, user_id) select gen_random_uuid(), 'account_deletion', ${userId}
          from generate_series(1, 1000)`,
    );
    expect(await loggedEvents(worker, userId)).toHaveLength(1001);
  });

  it('keeps no event of a transaction that rolled back', async () => {
    const userId = randomUUID();
    await expect(
      worker.transaction(async (tx) => {
        await tx.execute(sql`set local role enduva_worker`);
        await recordPrivacyEvent(tx, { type: 'account_deletion', userId });
        throw new Error('the change failed');
      }),
    ).rejects.toThrow('the change failed');
    expect(await loggedEvents(worker, userId)).toEqual([]);
  });

  it('refuses events that are not well-formed', async () => {
    await expect(appendEvent(worker, { type: 'account_deletion', userId: 'not-a-uuid' })).rejects.toThrow();
  });
});
