// Activity streams (ADR-0003): validation of an uploaded stream and the data derived from it. Pure, apart from zlib.
import { gzipSync, gunzipSync } from 'node:zlib';

import {
  type ActivitySport,
  ActivityStreamFile,
  type ActivityStreams,
  STREAM_FORMAT,
  STREAM_MAX_JSON_BYTES,
  streamChannels,
} from '@enduva/contracts';
import {
  type ActivityStream,
  encodePolyline,
  KILOMETRE_M,
  lttb,
  MOVING_SPEED_THRESHOLD_MPS,
  routePoints,
  splitsByDistance,
} from '@enduva/domain';

import { ProblemException } from '../problem/problem.js';
import type { Storage } from '../storage/storage.js';
import type { BeforePurge } from '../sync/purge.js';
import { activityEntity } from './activity-entity.js';

export const STREAM_BUCKET = 'activity-streams';
export const streamObjectPath = (userId: string, activityId: string) => `${userId}/${activityId}.json.gz`;

/** Points per channel in the chart preview, and route points in the polyline (ADR-0003). */
export const PREVIEW_POINTS = 500;
export const ROUTE_POINTS = 2500;

/**
 * Decompresses and validates an upload: `400 bad_request` unless it is gzip of a valid `ActivityStreamFile` whose
 * columns are as long as `time` and whose `time` strictly increases; `413 payload_too_large` if it inflates beyond
 * the JSON limit.
 */
export function parseStream(body: Buffer): ActivityStreamFile {
  let json: string;
  try {
    json = gunzipSync(body, { maxOutputLength: STREAM_MAX_JSON_BYTES }).toString('utf8');
  } catch (error) {
    const tooLarge = error instanceof RangeError || (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE';
    throw new ProblemException(tooLarge ? 'payload_too_large' : 'bad_request');
  }
  let parsed: ReturnType<typeof ActivityStreamFile.safeParse>;
  try {
    parsed = ActivityStreamFile.safeParse(JSON.parse(json));
  } catch {
    throw new ProblemException('bad_request');
  }
  if (!parsed.success) throw new ProblemException('bad_request');
  const stream = parsed.data;
  const { time } = stream;
  for (let i = 1; i < time.length; i++) if (time[i]! <= time[i - 1]!) throw new ProblemException('bad_request');
  for (const channel of streamChannels) {
    const values = stream[channel];
    if (values !== undefined && values.length !== time.length) throw new ProblemException('bad_request');
  }
  if ((stream.lat === undefined) !== (stream.lng === undefined)) throw new ProblemException('bad_request');
  return stream;
}

/** The stored object: the validated columns only, in a fixed order, gzip-compressed. */
export function serializeStream(stream: ActivityStreamFile): Buffer {
  const canonical: Record<string, unknown> = { format: STREAM_FORMAT, time: stream.time };
  for (const channel of streamChannels) if (stream[channel] !== undefined) canonical[channel] = stream[channel];
  return gzipSync(JSON.stringify(canonical));
}

/** Evenly spaced points plus the last one, at most `max`. */
function thin<T>(points: readonly T[], max: number): T[] {
  if (points.length <= max) return [...points];
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, k) => points[Math.round(k * step)]!);
}

export type StreamSummary = Omit<ActivityStreams, 'updatedAt'>;

/** The derived data of `app.activity_streams` (ADR-0003 → Derived data). */
export function summarizeStream(stream: ActivityStreamFile, sport: ActivitySport): StreamSummary {
  const { time } = stream;
  const channels = streamChannels.filter((channel) => stream[channel] !== undefined);
  const preview: StreamSummary['preview'] = {};
  for (const channel of channels) {
    const values = stream[channel]!;
    const picked = lttb(time, values, PREVIEW_POINTS);
    if (picked.length === 0) continue;
    preview[channel] = { time: picked.map((i) => time[i]!), values: picked.map((i) => values[i]!) };
  }
  const domainStream = stream as ActivityStream;
  const route = thin(routePoints(domainStream), ROUTE_POINTS);
  const splits =
    sport === 'swim_pool'
      ? []
      : splitsByDistance(domainStream, KILOMETRE_M, { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS[sport] }).map(
          ({ avgHeartRateBpm, maxHeartRateBpm, ...split }) => ({
            ...split,
            avgHeartRate: avgHeartRateBpm,
            maxHeartRate: maxHeartRateBpm,
          }),
        );
  return {
    sampleCount: time.length,
    durationS: time.at(-1)!,
    channels,
    preview,
    routePolyline: route.length < 2 ? null : encodePolyline(route),
    splits,
  };
}

/**
 * The sync purge's hook (ADR-0003 → Delete): removes the stream objects of the activity tombstones it is about to
 * purge. Without Storage it refuses, so tombstones aren't purged while their objects can't be removed.
 */
export const removePurgedStreams =
  (storage: Storage | undefined): BeforePurge =>
  async (entity, userId, ids) => {
    if (entity.name !== activityEntity.name) return;
    if (storage === undefined) throw new Error('Storage is not configured: activity tombstones are kept');
    await storage.remove(
      STREAM_BUCKET,
      ids.map((id) => streamObjectPath(userId, id)),
    );
  };
