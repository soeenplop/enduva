// The privacy log (`privacy_log.events` in the one database) in the e2e suites: append an event as the worker would,
// read the log back, and empty it between replay cases.
import type { Database } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { type LoggedEvent, type PrivacyEvent, privacyEvents, recordPrivacyEvent } from '../src/privacy-log/log.js';

/** Appends one event in a transaction of its own, as the worker role. */
export function appendEvent(worker: Database, event: PrivacyEvent, id?: string): Promise<void> {
  return worker.transaction(async (tx) => {
    await tx.execute(sql`set local role enduva_worker`);
    await recordPrivacyEvent(tx, event, id);
  });
}

/** The whole log in log order, each event with its time as a (millisecond) Date too; or only a user's events. */
export async function loggedEvents(
  worker: Database,
  userId?: string,
): Promise<(LoggedEvent & { readonly recordedAt: Date })[]> {
  const events: (LoggedEvent & { readonly recordedAt: Date })[] = [];
  for await (const event of privacyEvents(worker))
    if (userId === undefined || event.userId === userId)
      events.push({ ...event, recordedAt: new Date(event.recordedAtText) });
  return events;
}

/**
 * Empties the log, which the replay applies as a whole, so replay cases don't see each other's events. As the
 * superuser with triggers off: the log is append-only for everyone else, its owner included.
 */
export async function clearPrivacyLog(admin: Database): Promise<void> {
  await admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`delete from privacy_log.events`);
  });
}
