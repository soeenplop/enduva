// Privacy event log (task G1.3, ADR-0007) against its local stand-in: a database of its own on the local Supabase
// Postgres, provisioned with an owner and a runtime role. Appends are idempotent and durable, events come back in log
// order, the runtime role can neither change history nor the schema, and an unprovisioned log fails loudly.
import { randomUUID } from 'node:crypto';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type LoggedEvent,
  type PrivacyLog,
  PrivacyLogMismatchError,
  PrivacyLogUnprovisionedError,
  postgresPrivacyLog,
} from '../src/privacy-log/log.js';
import { provisionPrivacyLog } from '../src/privacy-log/provision.js';
import { localAuth } from './local-supabase.js';
import { privacyLogStandIn, type StandIn } from './privacy-log-standin.js';

const running = localAuth() !== undefined;
if (!running) console.warn('[skipped] local Supabase is not running: the privacy log tests need `db:start`');

async function all2(events: AsyncIterable<LoggedEvent>): Promise<LoggedEvent[]> {
  const out: LoggedEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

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
    // Two processes writing the same event at once store it once.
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

  async function attempts(url: string, statements: readonly string[]): Promise<string[]> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      const outcomes: string[] = [];
      for (const statement of statements)
        outcomes.push(
          await client.query(statement).then(
            () => 'allowed',
            (error: { code?: string; message: string }) => `${error.code}: ${error.message}`,
          ),
        );
      return outcomes;
    } finally {
      await client.end();
    }
  }

  const rewrites = [
    `update privacy_events set user_id = gen_random_uuid()`,
    `delete from privacy_events`,
    `truncate privacy_events`,
  ];

  it('gives the runtime role no way to change history or the schema', async () => {
    const outcomes = await attempts(standIn.url, [
      ...rewrites,
      `alter table privacy_events disable trigger privacy_events_no_update`,
      `drop trigger privacy_events_no_update on privacy_events`,
      `alter table privacy_events drop constraint privacy_events_id_key`,
      `drop table privacy_events`,
      `create table privacy_events_copy (id int)`,
      `create or replace function privacy_events_append_only() returns trigger language plpgsql as $$ begin return new; end $$`,
    ]);
    expect(outcomes.every((outcome) => /^42501: (permission denied|must be owner)/.test(outcome))).toBe(true);
  });

  it('lets the runtime role supply neither the log position nor the time', async () => {
    const outcomes = await attempts(standIn.url, [
      `insert into privacy_events (id, type, user_id, recorded_at)
       values (gen_random_uuid(), 'account_deletion', gen_random_uuid(), '2000-01-01')`,
      `insert into privacy_events (seq, id, type, user_id) overriding system value
       values (1, gen_random_uuid(), 'account_deletion', gen_random_uuid())`,
      `insert into privacy_events (id, type, user_id) values (gen_random_uuid(), 'account_deletion', gen_random_uuid())`,
    ]);
    expect(outcomes.slice(0, 2).every((outcome) => outcome.startsWith('42501: permission denied'))).toBe(true);
    expect(outcomes[2]).toBe('allowed');
  });

  it('keeps history append-only for the owner too', async () => {
    const outcomes = await attempts(standIn.ownerUrl, rewrites);
    expect(outcomes.every((outcome) => outcome.includes('append-only'))).toBe(true);
  });

  it('provisions idempotently, also twice at once, and keeps the events', async () => {
    const before = (await all(log)).length;
    const role = new URL(standIn.url).username;
    const password = decodeURIComponent(new URL(standIn.url).password);
    const again = () => provisionPrivacyLog({ ownerUrl: standIn.ownerUrl, appRole: role, appPassword: password });
    await Promise.all([again(), again()]);
    expect(await all(log)).toHaveLength(before);
  });

  it('fails loudly on an unprovisioned database instead of returning an empty history', async () => {
    const empty = await privacyLogStandIn({ provisioned: false });
    const unprovisioned = postgresPrivacyLog(empty.url);
    try {
      await expect(all(unprovisioned)).rejects.toBeInstanceOf(PrivacyLogUnprovisionedError);
      await expect(unprovisioned.append({ type: 'account_deletion', userId: randomUUID() })).rejects.toBeInstanceOf(
        PrivacyLogUnprovisionedError,
      );
    } finally {
      await unprovisioned.close();
      await empty.drop();
    }
  });

  it('checks the identity on every new connection, also after the database was replaced at the same address', async () => {
    const replacedAt = await privacyLogStandIn();
    const pooled = postgresPrivacyLog(replacedAt.url);
    try {
      const original = await pooled.instanceId();
      await pooled.append({ type: 'account_deletion', userId: randomUUID() }, undefined, original);
      // The volume is lost and the log recreated empty at the same address, same role, new identity; the pool's
      // connection to the old database ends with it.
      const url = new URL(replacedAt.url);
      const name = url.pathname.slice(1);
      const owner = new pg.Client({ connectionString: standIn.ownerUrl.replace(/\/[^/]+$/, '/postgres') });
      await owner.connect();
      await owner.query(`drop database ${name} with (force)`);
      await owner.end();
      await provisionPrivacyLog({
        ownerUrl: replacedAt.ownerUrl,
        appRole: url.username,
        appPassword: decodeURIComponent(url.password),
        instanceId: randomUUID(),
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(
        pooled.append({ type: 'account_deletion', userId: randomUUID() }, undefined, original),
      ).rejects.toBeInstanceOf(PrivacyLogMismatchError);
      await expect(pooled.deletedUserIds(original)).rejects.toBeInstanceOf(PrivacyLogMismatchError);
      await expect(all2(pooled.events({ expectedInstance: original }))).rejects.toBeInstanceOf(PrivacyLogMismatchError);
      expect(await pooled.instanceId()).not.toBe(original);
    } finally {
      await pooled.close();
      await replacedAt.drop();
    }
  });

  it('rejects when the log is unreachable, so the caller does nothing irreversible', async () => {
    const down = postgresPrivacyLog('postgresql://postgres:postgres@127.0.0.1:1/postgres');
    await expect(down.append({ type: 'account_deletion', userId: randomUUID() })).rejects.toThrow();
    await down.close();
  });
});
