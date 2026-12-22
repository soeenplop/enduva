import { type Database, withWorkerScanTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

/** One bounded batch across users. The database fixes both the retention window and the batch size. */
export async function purgeExpiredPlanDrafts(db: Database): Promise<number> {
  return withWorkerScanTx(db, async (tx) => {
    const { rows } = await tx.execute<{ removed: number }>(sql`select app.purge_expired_plan_drafts() as removed`);
    return rows[0]?.removed ?? 0;
  });
}
