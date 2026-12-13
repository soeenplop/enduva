import type { SyncFeature, SyncOp, SyncRecord } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql, type SQL } from 'drizzle-orm';
import type * as z from 'zod';

import { activityEntity, analysedActivityEntity } from '../activities/activity-entity.js';
import { bodyMetricEntity } from '../body/entity.js';
import { DIARY_ENTITIES } from '../diary/entities.js';
import { analysedStrengthEntities, STRENGTH_ENTITIES } from '../strength/entities.js';
import { vo2maxReadingEntity } from '../vo2max/reading-entity.js';

/**
 * A synced entity (ADR-0004 → Entity registry). Its table follows the synced-table checklist in packages/db/README.md,
 * and its migration registers `name` in app.sync_entities; push, pull and snapshot are generic over these entries.
 */
export interface SyncEntity {
  /** Wire name, e.g. `activity`. Lowercase, unique. */
  readonly name: string;
  readonly table: { readonly schema: string; readonly name: string };
  /** The whole `upsert` payload. Make it strict, so unknown fields are refused rather than dropped. */
  readonly payload: z.ZodType<Record<string, unknown>>;
  /** Payload field → column, for every field the client writes and reads. */
  readonly columns: Readonly<Record<string, string>>;
  /**
   * Health data: while the user has no active `health_data` consent, pull, snapshot and push results return none of
   * its live rows; tombstones still flow through pull (and delete push results), while snapshots omit tombstones
   * altogether (task 0.13a, see `hasActiveConsent` and `healthDataVisible`).
   */
  readonly healthData?: boolean;
  /** Refuses a mutation before it is applied, e.g. without a needed consent: the `rejected` reason, or undefined. */
  readonly admit?: (tx: Transaction, op: SyncOp) => Promise<'consent_required' | undefined>;
  /** Runs in the mutation's savepoint after it was applied, with the written row (a tombstone after a delete). */
  readonly afterApply?: (tx: Transaction, row: SyncRow) => Promise<void>;
  /**
   * Payload fields only clients that name `feature` in `X-Enduva-Sync-Features` read and write (`SYNC_FEATURES`):
   * for the others, records leave them out and pushes leave their stored values unchanged, so builds installed
   * before the fields existed keep decoding and editing the rows (`SyncRegistry.forFeatures`).
   */
  readonly gated?: { readonly feature: SyncFeature; readonly fields: readonly string[] };
}

/** A synced row as `to_jsonb(t)` returns it: column names as keys. */
export type SyncRow = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly version: number;
  readonly deleted_at: string | null;
};

export const tableOf = (entity: SyncEntity): SQL =>
  sql`${sql.identifier(entity.table.schema)}.${sql.identifier(entity.table.name)}`;

export function toRecord(entity: SyncEntity, row: SyncRow): SyncRecord {
  const deleted = row.deleted_at !== null;
  return {
    entity: entity.name,
    id: row.id,
    version: row.version,
    deleted,
    data: deleted
      ? null
      : Object.fromEntries(Object.entries(entity.columns).map(([field, column]) => [field, row[column] ?? null])),
  };
}

/**
 * Plain read of whether the user has an active `health_data` consent, without taking a row lock. Used by the
 * `REPEATABLE READ` snapshot (which may run read-only); `push` and `pull` use `hasActiveConsent` instead so the
 * consent row stays locked through result construction. Without consent, deletes still flow through pull, and a cursor
 * issued meanwhile expires once consent is granted again, so the client's full resync returns the rows it missed.
 */
export async function healthDataVisible(tx: Transaction): Promise<boolean> {
  const { rows } = await tx.execute(
    sql`select 1 from app.consents
        where user_id = app.current_user_id() and purpose = 'health_data' and revoked_at is null`,
  );
  return rows.length > 0;
}

/** The row may be returned: not live health data, or the user has consented. */
export const visible = (entity: SyncEntity, row: SyncRow, health: boolean): boolean =>
  health || entity.healthData !== true || row.deleted_at !== null;

const entityName = /^[a-z][a-z0-9_]{0,62}$/;

/** The registered entities by wire name. */
export class SyncRegistry {
  private readonly byName: ReadonlyMap<string, SyncEntity>;

  constructor(entities: readonly SyncEntity[]) {
    const byName = new Map<string, SyncEntity>();
    for (const entity of entities) {
      if (!entityName.test(entity.name) || byName.has(entity.name))
        throw new Error(`Invalid or duplicate sync entity name: ${entity.name}`);
      byName.set(entity.name, entity);
    }
    this.byName = byName;
  }

  get(name: string): SyncEntity | undefined {
    return this.byName.get(name);
  }

  all(): readonly SyncEntity[] {
    return [...this.byName.values()];
  }

  /** The registry as a client naming `features` sees it: gated fields of the features it lacks are not synced. */
  forFeatures(features: ReadonlySet<SyncFeature>): SyncRegistry {
    return new SyncRegistry(
      this.all().map((entity) =>
        entity.gated === undefined || features.has(entity.gated.feature)
          ? entity
          : {
              ...entity,
              columns: Object.fromEntries(
                Object.entries(entity.columns).filter(([field]) => !entity.gated!.fields.includes(field)),
              ),
            },
      ),
    );
  }
}

/**
 * The entities the API syncs in production. Entity tasks add theirs here; each one's migration
 * registers its name in app.sync_entities. Tests register their own through `AppOptions.syncEntities`.
 */
export const SYNC_ENTITIES: readonly SyncEntity[] = [
  activityEntity,
  vo2maxReadingEntity,
  ...STRENGTH_ENTITIES,
  ...DIARY_ENTITIES,
  bodyMetricEntity,
];

/**
 * The production entities; with AI configured, a new activity (task 1.9) and a finished workout (#520) also queue
 * their analysis.
 */
export const syncEntities = (ai: { readonly quota: number } | undefined): readonly SyncEntity[] =>
  ai === undefined
    ? SYNC_ENTITIES
    : [
        analysedActivityEntity(ai.quota),
        vo2maxReadingEntity,
        ...analysedStrengthEntities(ai.quota),
        ...DIARY_ENTITIES,
        bodyMetricEntity,
      ];
