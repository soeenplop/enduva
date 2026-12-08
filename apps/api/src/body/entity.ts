import { BodyMetricData } from '@enduva/contracts';

import { hasActiveConsent } from '../consent/consent.js';
import type { SyncEntity } from '../sync/entity.js';

/**
 * The synced entity `body_metric` (task 3.3b): a weight, body fat percentage or circumference, manual or a HealthKit
 * sample. Health data: writes need an active `health_data` consent, a delete doesn't, and pull and snapshot hide its
 * live rows without one. `(source, externalId)` is unique per user, tombstones included, so a HealthKit sample is
 * stored once: a re-push with the same entity id is a conflict, one with another id is `rejected`
 * (`constraint_violation`). The sample id is stored in lower case, and a HealthKit tombstone is never purged, so the key
 * holds for good. Source and sample id are fixed at create (a trigger; an update changing them is `rejected`).
 */
export const bodyMetricEntity: SyncEntity = {
  name: 'body_metric',
  table: { schema: 'app', name: 'body_metrics' },
  payload: BodyMetricData,
  columns: {
    kind: 'kind',
    value: 'value',
    measuredAt: 'measured_at',
    timeZone: 'time_zone',
    source: 'source',
    externalId: 'external_id',
  } satisfies Record<keyof BodyMetricData, string>,
  healthData: true,
  admit: async (tx, op) =>
    op === 'delete' || (await hasActiveConsent(tx, 'health_data')) ? undefined : 'consent_required',
};
