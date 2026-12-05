import { Vo2maxReadingData } from '@enduva/contracts';

import { hasActiveConsent } from '../consent/consent.js';
import type { SyncEntity } from '../sync/entity.js';

/**
 * The synced entity `vo2max_reading` (task 1.13): a device VO2max value, e.g. an Apple Health `vo2Max` sample. Health
 * data, so writes need an active `health_data` consent; a delete doesn't. `(source, externalId)` is unique per user,
 * tombstones included, so a sample is stored once: a re-push with the same entity id is a conflict, one with another
 * id is `rejected` (`constraint_violation`).
 */
export const vo2maxReadingEntity: SyncEntity = {
  name: 'vo2max_reading',
  table: { schema: 'app', name: 'vo2max_readings' },
  payload: Vo2maxReadingData,
  columns: {
    measuredAt: 'measured_at',
    timeZone: 'time_zone',
    value: 'value',
    source: 'source',
    externalId: 'external_id',
  } satisfies Record<keyof Vo2maxReadingData, string>,
  healthData: true,
  admit: async (tx, op) =>
    op === 'delete' || (await hasActiveConsent(tx, 'health_data')) ? undefined : 'consent_required',
};
