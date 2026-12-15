import { Controller, Get, Header, Inject, Param } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import type { ActivitySport, PublicActivityShare, PublicActivitySplit } from '@enduva/contracts';
import { type Database, withPublicApiTx } from '@enduva/db';
import {
  decodePolyline,
  HUNDRED_METRES_M,
  KILOMETRE_M,
  type PrivacyZoneArea,
  redactRoute,
  speedMps,
  speedToPace,
} from '@enduva/domain';
import { sql } from 'drizzle-orm';

import { Public } from '../auth/auth.guard.js';
import { DATABASE } from '../db/database.js';
import { ProblemException } from '../problem/problem.js';
import { ShareOwnerCheck } from './share-owner-check.js';

/** Rate limit per client IP for public share lookups. */
export const PUBLIC_SHARE_LIMIT = 60;
export const PUBLIC_SHARE_WINDOW_SECONDS = 60;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

interface RawSplit {
  readonly index: number;
  readonly startS: number;
  readonly endS: number;
  readonly elapsedS: number;
  readonly movingS: number;
  readonly distanceM: number;
  readonly avgHeartRate?: number | null;
  readonly maxHeartRate?: number | null;
}

interface RawPublicShare {
  readonly includeRoute: boolean;
  readonly includeHeartRate: boolean;
  readonly sport: ActivitySport;
  readonly startedAt: string;
  readonly timeZone: string;
  readonly durationS: number;
  readonly movingTimeS: number | null;
  readonly distanceM: number | null;
  readonly elevationGainM: number | null;
  readonly avgSpeedMps: number | null;
  readonly title: string | null;
  readonly description: string | null;
  readonly avgHeartRate: number | null;
  readonly maxHeartRate: number | null;
  readonly splits: readonly RawSplit[];
  readonly routePolyline: string | null;
  readonly privacyZones: readonly PrivacyZoneArea[];
}

function paceOf(raw: RawPublicShare): PublicActivityShare['pace'] {
  if (raw.sport === 'ride' || raw.sport === 'other') return null;
  const unitM = raw.sport === 'swim_pool' || raw.sport === 'swim_open_water' ? HUNDRED_METRES_M : KILOMETRE_M;
  const time = raw.movingTimeS ?? raw.durationS;
  const speed = raw.avgSpeedMps ?? (raw.distanceM === null ? null : speedMps(raw.distanceM, time));
  const secondsPerUnit = speed === null ? null : speedToPace(speed, unitM);
  return secondsPerUnit === null ? null : { unitM, seconds: secondsPerUnit };
}

function allowlistedSplits(splits: readonly RawSplit[], includeHeartRate: boolean): PublicActivitySplit[] {
  return splits.map((split) => ({
    index: split.index,
    startS: split.startS,
    endS: split.endS,
    elapsedS: split.elapsedS,
    movingS: split.movingS,
    distanceM: split.distanceM,
    ...(includeHeartRate
      ? {
          avgHeartRate: split.avgHeartRate ?? null,
          maxHeartRate: split.maxHeartRate ?? null,
        }
      : {}),
  }));
}

/**
 * Unauthenticated public share endpoint (`GET /v1/shares/:token`, task 1.10a).
 *
 * Uses a strict allowlist DTO, dynamically redacts the route against the owner's current privacy zones, refuses
 * revoked links, deleted activities/accounts and withdrawn health-data consent with 404, and always emits
 * `Cache-Control: no-store` (including on 404 via `ProblemFilter`). The owner is checked at Supabase Auth first
 * (ADR-0010 → Public shares): gone, banned or marked for deletion answers 404; Auth unavailable answers `503
 * auth_unavailable`, never the content.
 */
@Controller('shares')
export class PublicSharesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ShareOwnerCheck) private readonly owners: ShareOwnerCheck,
  ) {}

  @Public()
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: PUBLIC_SHARE_LIMIT, ttl: seconds(PUBLIC_SHARE_WINDOW_SECONDS) } })
  async get(@Param('token') token: string): Promise<PublicActivityShare> {
    if (!TOKEN_PATTERN.test(token)) throw new ProblemException('not_found');

    const owner = await withPublicApiTx(this.db, async (tx) => {
      const { rows } = await tx.execute<{ owner: string | null }>(
        sql`select app.activity_share_owner(${token}) as owner`,
      );
      return rows[0]?.owner ?? null;
    });
    if (owner === null) throw new ProblemException('not_found');
    const state = await this.owners.check(owner);
    if (state === 'unavailable') throw new ProblemException('auth_unavailable');
    if (state === 'gone') throw new ProblemException('not_found');

    const raw = await withPublicApiTx(this.db, async (tx) => {
      const { rows } = await tx.execute<{ data: RawPublicShare | null }>(
        sql`select app.public_activity_share(${token}) as data`,
      );
      return rows[0]?.data ?? null;
    });
    if (raw === null) throw new ProblemException('not_found');

    const response: PublicActivityShare = {
      sport: raw.sport,
      startedAt: new Date(raw.startedAt).toISOString(),
      timeZone: raw.timeZone,
      durationS: raw.durationS,
      movingTimeS: raw.movingTimeS,
      distanceM: raw.distanceM,
      elevationGainM: raw.elevationGainM,
      pace: paceOf(raw),
      avgSpeedMps: raw.avgSpeedMps,
      title: raw.title,
      description: raw.description,
      includeRoute: raw.includeRoute,
      includeHeartRate: raw.includeHeartRate,
      // 1 km splits mean nothing for another sport, e.g. one changed to `other` after its stream was stored.
      splits: raw.sport === 'other' ? [] : allowlistedSplits(raw.splits, raw.includeHeartRate),
      ...(raw.includeHeartRate
        ? {
            avgHeartRate: raw.avgHeartRate,
            maxHeartRate: raw.maxHeartRate,
          }
        : {}),
      ...(raw.includeRoute
        ? (() => {
            const redacted = redactRoute(
              raw.routePolyline === null ? [] : decodePolyline(raw.routePolyline),
              raw.privacyZones,
            );
            return {
              route: {
                segmentPolylines: [...redacted.segmentPolylines],
                bounds: redacted.bounds,
              },
            };
          })()
        : {}),
    };

    return response;
  }
}
