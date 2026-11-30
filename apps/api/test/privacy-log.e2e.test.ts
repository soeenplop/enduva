// Privacy event log (task G1.3, ADR-0007) against its local stand-in: a database of its own on the local Supabase
// Postgres. Appends are idempotent and durable, events come back in log order, and nothing can change or remove one.
import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type LoggedEvent, type PrivacyLog, postgresPrivacyLog } from '../src/privacy-log/log.js';
import { localAuth } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';

const running = localAuth() !== undefined;
if (!running) console.warn('[skipped] local Supabase is not running: the privacy log tests need `db:start`');

async function all(log: PrivacyLog): Promise<LoggedEvent[]> {
  const events: LoggedEvent[] = [];
  for await (const event of log.events()) events.push(event);
  return events;
}

describe.skipIf(!running)('privacy event log (local stand-in)', () => {
  let standIn: StandIn;
  let log: PrivacyLog;

  beforeAll(async () => {
    standIn = await privacyLogStandIn();
    log = postgresPrivacyLog(standIn.url);
  });

  afterAll(async () => {
    await log?.close();
    await standIn?.drop();
  });

  it('stores each event once, in log order, and reads it back', async () => {
    const userId = randomUUID();
    const id = randomUUID();
    // Two processes opening a fresh log at once both set up the schema.
    const other = postgresPrivacyLog(standIn.url);
    await Promise.all([
      log.append({ type: 'account_deletion', userId }, id),
      other.append({ type: 'account_deletion', userId }, id),
    ]);
    await other.close();
    await log.append({
      type: 'consent_change',
      userId,
      purpose: 'health_data',
      granted: false,
      consentVersion: null,
      source: 'web',
    });
    await log.append({ type: 'health_data_purge', userId, before: '2026-11-30T10:00:00.000Z' });

    const events = (await all(log)).filter((event) => event.userId === userId);
    expect(events.map((event) => event.type)).toEqual(['account_deletion', 'consent_change', 'health_data_purge']);
    expect(events[0]?.id).toBe(id);
    expect(events[1]).toMatchObject({ purpose: 'health_data', granted: false, consentVersion: null, source: 'web' });
    expect(events[2]).toMatchObject({ before: '2026-11-30T10:00:00.000Z' });
    expect(events[0]!.seq < events[1]!.seq).toBe(true);
  });

  it('reads past a page boundary', async () => {
    const userId = randomUUID();
    await log.append({ type: 'account_deletion', userId });
    const client = new pg.Client({ connectionString: standIn.url });
    await client.connect();
    await client.query(
      `insert into privacy_events (id, type, user_id) select gen_random_uuid(), 'account_deletion', $1
       from generate_series(1, 1000)`,
      [userId],
    );
    await client.end();
    expect((await all(log)).filter((event) => event.userId === userId)).toHaveLength(1001);
  });

  it('refuses events that are not well-formed', async () => {
    await expect(log.append({ type: 'account_deletion', userId: 'not-a-uuid' })).rejects.toThrow();
  });

  it('is append-only: no update, delete or truncate', async () => {
    const client = new pg.Client({ connectionString: standIn.url });
    await client.connect();
    try {
      for (const statement of [
        `update privacy_events set user_id = gen_random_uuid()`,
        `delete from privacy_events`,
        `truncate privacy_events`,
      ])
        await expect(client.query(statement)).rejects.toThrow(/append-only/);
    } finally {
      await client.end();
    }
  });

  it('rejects when the log is unreachable, so the caller does nothing irreversible', async () => {
    const down = postgresPrivacyLog('postgresql://postgres:postgres@127.0.0.1:1/postgres');
    await expect(down.append({ type: 'account_deletion', userId: randomUUID() })).rejects.toThrow();
    await down.close();
  });
});
