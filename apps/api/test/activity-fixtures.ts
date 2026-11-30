// Fixtures for the activity suites (task 1.1).
import type { Database } from '@enduva/db';
import { sql } from 'drizzle-orm';

/**
 * Inserts an activity with a stream row for `userId` as the migration role (`admin`). Synced rows are written as their
 * own user (the stamp trigger), so the claims are set in the same transaction.
 */
export async function seedActivity(admin: Database, userId: string): Promise<string> {
  return admin.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId })}, true)`);
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.activities (id, user_id, sport, started_at, time_zone, duration_s, source)
          values (gen_random_uuid(), ${userId}, 'run', now(), 'Europe/Berlin', 60, 'manual') returning id`,
    );
    const id = rows[0]!.id;
    await tx.execute(
      sql`insert into app.activity_streams (activity_id, user_id, sample_count, duration_s, channels, preview)
          values (${id}, ${userId}, 1, 0, '{}', '{}')`,
    );
    return id;
  });
}
