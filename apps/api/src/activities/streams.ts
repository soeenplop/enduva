// Activity streams (ADR-0003): reading and validating an upload, the data derived from it, and the object keys.
import type { IncomingMessage } from 'node:http';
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
  cumulativeDistance,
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
/** The folder of one activity's objects. UUIDs in their canonical lower-case form, whatever spelling a client sent. */
export const streamFolder = (userId: string, activityId: string) =>
  `${userId.toLowerCase()}/${activityId.toLowerCase()}`;
/** The object of one stream revision (ADR-0003 → Revisions). */
export const streamObjectPath = (userId: string, activityId: string, revision: string) =>
  `${streamFolder(userId, activityId)}/${revision.toLowerCase()}.json.gz`;

/** Points per channel in the chart preview, and route points in the polyline (ADR-0003). */
export const PREVIEW_POINTS = 500;
export const ROUTE_POINTS = 2500;
/**
 * Bound of the split derivation (ADR-0003 → Limits): `summarizeRanges` scans every sample per split, so at most 300
 * splits and samples × splits ≤ 10,000,000. Beyond, the upload gets no splits.
 */
export const MAX_SPLITS = 300;
export const MAX_SPLIT_WORK = 10_000_000;
/** How long a client may take to send a stream. */
export const STREAM_UPLOAD_TIMEOUT_MS = 60_000;

/**
 * Reads the request body before any database work (ADR-0003 → Revisions): at most `max` bytes within `timeoutMs`.
 * Over the limit (declared or streamed) it is `413 payload_too_large`, too slow `408 request_timeout`. A body over
 * the limit is read to its end and dropped before the answer, so the client, still sending, receives the problem
 * instead of a reset; only beyond `drainMax` bytes, or on the timeout, the answer comes right away and `onClose` marks
 * the connection to be closed after it.
 */
export function readBody(
  request: IncomingMessage,
  max: number,
  timeoutMs: number,
  onClose: () => void = () => undefined,
  drainMax = 4 * max,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      outcome();
    };
    const refuseNow = (code: 'payload_too_large' | 'request_timeout') =>
      finish(() => {
        onClose();
        request.removeAllListeners('data');
        request.resume();
        reject(new ProblemException(code));
      });
    const timer = setTimeout(() => refuseNow(tooLarge ? 'payload_too_large' : 'request_timeout'), timeoutMs);
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) {
      if (declared > drainMax) return refuseNow('payload_too_large');
      tooLarge = true;
    }
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) tooLarge = true;
      if (size > drainMax) refuseNow('payload_too_large');
      else if (!tooLarge) chunks.push(chunk);
    });
    request.once('error', (error) => finish(() => reject(error)));
    request.once('end', () =>
      finish(() => (tooLarge ? reject(new ProblemException('payload_too_large')) : resolve(Buffer.concat(chunks)))),
    );
  });
}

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
  // Cumulative distance never decreases over its present samples (packages/domain → ActivityStream).
  let last = -Infinity;
  for (const value of stream.distance ?? []) {
    if (value === null) continue;
    if (value < last) throw new ProblemException('bad_request');
    last = value;
  }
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

/**
 * Whether 1 km splits are derived on upload: not in the pool, and within the bound on split count and work. The
 * distance is the one the splits use, so a GPS-derived distance is bounded too (one linear pass).
 */
export function withinSplitBound(stream: ActivityStreamFile, sport: ActivitySport): boolean {
  if (sport === 'swim_pool') return false;
  const distance = cumulativeDistance(stream as ActivityStream);
  if (distance === null || distance.length < 2) return false;
  const splits = Math.ceil((distance.at(-1)! - distance[0]!) / KILOMETRE_M);
  return splits <= MAX_SPLITS && splits * stream.time.length <= MAX_SPLIT_WORK;
}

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
  const splits = withinSplitBound(stream, sport)
    ? splitsByDistance(domainStream, KILOMETRE_M, { minSpeedMps: MOVING_SPEED_THRESHOLD_MPS[sport] }).map(
        ({ avgHeartRateBpm, maxHeartRateBpm, ...split }) => ({
          ...split,
          avgHeartRate: avgHeartRateBpm,
          maxHeartRate: maxHeartRateBpm,
        }),
      )
    : [];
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
 * The sync purge's hook (ADR-0003 → Delete): removes every object of the activity tombstones it is about to purge,
 * current and orphaned revisions alike. Without Storage it refuses, so tombstones aren't purged while their objects
 * can't be removed.
 */
export const removePurgedStreams =
  (storage: Storage | undefined): BeforePurge =>
  async (entity, userId, ids) => {
    if (entity.name !== activityEntity.name) return;
    if (storage === undefined) throw new Error('Storage is not configured: activity tombstones are kept');
    for (const id of ids) {
      const paths = await storage.listObjects(STREAM_BUCKET, streamFolder(userId, id));
      if (paths.length > 0) await storage.remove(STREAM_BUCKET, paths);
    }
  };
