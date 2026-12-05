import type { Transaction } from '@enduva/db';
import { estimateVo2max, type Thresholds, type Vo2maxSession } from '@enduva/domain';
import { sql } from 'drizzle-orm';

/**
 * Refreshes the VO2max estimate of an activity of the transaction's user (task 1.13), with the thresholds of its day.
 * Called with the activity's load, so edits, threshold changes and the recompute job keep it current. Estimates live
 * in their own table and never touch a device value; the trend prefers the device value of a day.
 */
export async function refreshVo2maxEstimate(
  tx: Transaction,
  activityId: string,
  version: number,
  session: Vo2maxSession,
  thresholds: Thresholds,
): Promise<void> {
  const estimate = estimateVo2max(session, thresholds);
  if (estimate === null) {
    await tx.execute(sql`delete from app.vo2max_estimates where activity_id = ${activityId}`);
    return;
  }
  await tx.execute(
    sql`insert into app.vo2max_estimates (activity_id, user_id, value, method, activity_version, computed_at)
        values (${activityId}, app.current_user_id(), ${estimate.value}, ${estimate.method}, ${version}, now())
        on conflict (activity_id) do update set value = excluded.value, method = excluded.method,
          activity_version = excluded.activity_version, computed_at = excluded.computed_at`,
  );
}
