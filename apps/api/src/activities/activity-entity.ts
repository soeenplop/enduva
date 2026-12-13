import { ActivityData } from '@enduva/contracts';
import { sql } from 'drizzle-orm';

import { queueAnalysisOnIngest } from '../ai/training/analysis.js';
import { hasActiveConsent } from '../consent/consent.js';
import { refreshCompletion } from '../plans/completion.js';
import type { SyncEntity } from '../sync/entity.js';
import { refreshActivityLoad } from '../training-load/activity-load.js';

/** Payload field → column of app.activities, for every field of `ActivityData`. */
export const ACTIVITY_COLUMNS = {
  sport: 'sport',
  subType: 'sub_type',
  startedAt: 'started_at',
  timeZone: 'time_zone',
  durationS: 'duration_s',
  movingTimeS: 'moving_time_s',
  distanceM: 'distance_m',
  elevationGainM: 'elevation_gain_m',
  avgHeartRate: 'avg_heart_rate',
  maxHeartRate: 'max_heart_rate',
  avgSpeedMps: 'avg_speed_mps',
  maxSpeedMps: 'max_speed_mps',
  avgCadence: 'avg_cadence',
  energyKcal: 'energy_kcal',
  rpe: 'rpe',
  title: 'title',
  description: 'description',
  privateNotes: 'private_notes',
  source: 'source',
  externalId: 'external_id',
  device: 'device',
  laps: 'laps',
} as const satisfies Record<keyof ActivityData, string>;

/**
 * The synced entity `activity` (ADR-0003, ADR-0004). Activity data is health data: creating, editing or restoring
 * one needs an active `health_data` consent (task 0.13a); a delete doesn't, so a user who withdrew it can still
 * remove their data. A written activity gets its training load (task 1.12b) and completes or reopens a planned session
 * (task 4.1).
 */
export const activityEntity: SyncEntity = {
  name: 'activity',
  table: { schema: 'app', name: 'activities' },
  // `laps` goes to a jsonb column as JSON text: a JavaScript array would be sent as a Postgres array.
  payload: ActivityData.transform((data) => ({ ...data, laps: JSON.stringify(data.laps) })),
  columns: ACTIVITY_COLUMNS,
  healthData: true,
  admit: async (tx, op) =>
    op === 'delete' || (await hasActiveConsent(tx, 'health_data')) ? undefined : 'consent_required',
  // Revoke any active share and remove the AI analysis when tombstoned, so a later sync restore never silently
  // re-exposes it, and refresh load.
  afterApply: async (tx, row) => {
    if (row.deleted_at !== null) {
      await tx.execute(sql`delete from app.activity_shares where activity_id = ${row.id}`);
      await tx.execute(sql`delete from app.activity_analyses where activity_id = ${row.id}`);
    }
    await refreshActivityLoad(tx, row.id);
    await refreshCompletion(tx, { kind: 'activity', id: row.id }, row.version === 1);
  },
};

/**
 * `activityEntity` that also queues the AI analysis of each new activity (task 1.9), for when AI is configured: with
 * `quota`, the user's `AI_DAILY_QUOTA`.
 */
export const analysedActivityEntity = (quota: number): SyncEntity => ({
  ...activityEntity,
  afterApply: async (tx, row) => {
    await activityEntity.afterApply?.(tx, row);
    if (row.version === 1 && row.deleted_at === null) await queueAnalysisOnIngest(tx, row.id, quota);
  },
});
