// Activity streams (ADR-0003): reading and validating an upload, the data derived from it, and the object keys.
import { randomUUID } from 'node:crypto';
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
  ALL_STANDARD_EFFORT_DISTANCES_M,
  bestEffortsForDistances,
  cumulativeDistance,
  type DistanceBestEffort,
  encodePolyline,
  KILOMETRE_M,
  lttb,
  MOVING_SPEED_THRESHOLD_MPS,
  routePoints,
  splitsByDistance,
} from '@enduva/domain';

import { type Database, type Transaction, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { ProblemException } from '../problem/problem.js';
import { refreshActivityLoad } from '../training-load/activity-load.js';
import type { Storage } from '../storage/storage.js';
import type { PurgeObjects } from '../sync/purge.js';
import { activityEntity } from './activity-entity.js';
import { isValidStream } from './stream-validation.js';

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
  if (!parsed.success || !isValidStream(parsed.data)) throw new ProblemException('bad_request');
  return parsed.data;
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

export type StreamSummary = Omit<ActivityStreams, 'updatedAt'> & {
  readonly bestEfforts: readonly DistanceBestEffort[];
};

/**
 * Whether 1 km splits are derived on upload: not in the pool, and within the bound on split count and work. The
 * distance is the one the splits use, so a GPS-derived distance is bounded too (one linear pass).
 */
export function withinSplitBound(stream: ActivityStreamFile, sport: ActivitySport): boolean {
  if (sport === 'swim_pool' || sport === 'other') return false;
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
  const bestEfforts = bestEffortsForDistances(domainStream, ALL_STANDARD_EFFORT_DISTANCES_M);
  return {
    sampleCount: time.length,
    durationS: time.at(-1)!,
    channels,
    preview,
    routePolyline: route.length < 2 ? null : encodePolyline(route),
    splits,
    bestEfforts,
  };
}

/**
 * Stores a validated stream of a live activity, as a new revision (ADR-0003 → Revisions): derives the preview, route
 * and splits, takes the per-activity upload lock, uploads the object and points the stream row at it. Runs in the
 * caller's transaction, which has locked the user's feed, checked the consent and locked the activity row (`for share`) and bounds itself
 * with `STREAM_UPLOAD_TX_TIMEOUT_MS`. Recomputes the activity's training load from the stream (ADR-0006). Returns the
 * row as `to_jsonb` renders it. `503 storage_unavailable` if the upload fails.
 */
export async function writeStream(
  tx: Transaction,
  storage: Storage,
  activity: { readonly id: string; readonly user_id: string; readonly sport: ActivitySport },
  stream: ActivityStreamFile,
): Promise<Record<string, unknown>> {
  const derived = summarizeStream(stream, activity.sport);
  // One upload per activity at a time, the first one included: the row and the object it names always come from the
  // same upload. Taken after the ownership check, so nobody waits on another user's activity.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`activity_streams:${activity.id}`}, 0))`);
  // A new revision; the previous one's object stays for the grace period, so a download that read it just before
  // this commit still finds it, and the stream sweep removes it later (ADR-0003 → Stream sweep).
  const revision = randomUUID();
  await storage
    .upload(
      STREAM_BUCKET,
      streamObjectPath(activity.user_id, activity.id, revision),
      serializeStream(stream),
      'application/gzip',
    )
    .catch(() => {
      throw new ProblemException('storage_unavailable');
    });
  const { rows } = await tx.execute<{ row: Record<string, unknown> }>(
    sql`insert into app.activity_streams as s
          (activity_id, user_id, sample_count, duration_s, channels, preview, route_polyline, splits, best_efforts, revision)
        values (${activity.id}, app.current_user_id(), ${derived.sampleCount}, ${derived.durationS},
                ${`{${derived.channels.join(',')}}`}, ${JSON.stringify(derived.preview)}, ${derived.routePolyline},
                ${JSON.stringify(derived.splits)}, ${JSON.stringify(derived.bestEfforts)}::jsonb, ${revision})
        on conflict (activity_id) do update set sample_count = excluded.sample_count,
          duration_s = excluded.duration_s, channels = excluded.channels, preview = excluded.preview,
          route_polyline = excluded.route_polyline, splits = excluded.splits, best_efforts = excluded.best_efforts,
          revision = excluded.revision
        returning to_jsonb(s) as row`,
  );
  await refreshActivityLoad(tx, activity.id, { revision, stream: stream as ActivityStream });
  return rows[0]!.row;
}

/** The current revision's key of a live activity's stream, or undefined. */
async function currentStreamKey(tx: Transaction, id: string): Promise<string | undefined> {
  const { rows } = await tx.execute<{ id: string; user_id: string; revision: string }>(
    sql`select a.id, a.user_id, s.revision from app.activities a join app.activity_streams s on s.activity_id = a.id
        where a.id = ${id} and a.deleted_at is null`,
  );
  const found = rows[0];
  return found === undefined ? undefined : streamObjectPath(found.user_id, found.id, found.revision);
}

/**
 * Opens the full stream of a live activity: the object of the revision its row names, so exactly the derived data the
 * detail shows. If the object is missing (a replacement committed and the sweep removed the selected revision, or a
 * transient Storage miss), the current revision is read again (a new statement sees the commit) and opened once more,
 * whether it changed or not. Undefined if the activity has no stream (any more) or the object is still missing. Storage failures are `503 storage_unavailable`.
 */
export async function openCurrentStream(
  tx: Transaction,
  storage: Storage,
  id: string,
): Promise<ReadableStream<Uint8Array> | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const key = await currentStreamKey(tx, id);
    if (key === undefined) return undefined;
    const body = await storage.open(STREAM_BUCKET, key).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    if (body !== undefined) return body;
  }
  return undefined;
}

/**
 * The stream objects of purged activity tombstones (ADR-0003 → Delete): the current revision's key of each, read in
 * the purge transaction and removed after its commit. Superseded revisions have no row; the stream sweep removes them.
 */
export const purgedStreamObjects = (storage: Storage): PurgeObjects => ({
  async collect(tx, entity, ids) {
    if (entity.name !== activityEntity.name) return [];
    const { rows } = await tx.execute<{ user_id: string; activity_id: string; revision: string }>(
      sql`select user_id, activity_id, revision from app.activity_streams
          where activity_id = any(${`{${ids.join(',')}}`}::uuid[])`,
    );
    return rows.map((row) => streamObjectPath(row.user_id, row.activity_id, row.revision));
  },
  remove: (keys) => storage.remove(STREAM_BUCKET, keys),
});

/**
 * Longest an upload transaction may run (`transaction_timeout`): from the ownership check over the object upload to
 * the commit of the row that names it.
 */
export const STREAM_UPLOAD_TX_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * How long an object that no stream row names is kept (ADR-0003 → Stream sweep). Far longer than an upload
 * transaction can run, so the sweep never removes an object whose row is still about to commit, with an ample margin
 * for clock differences between Storage and the worker.
 */
export const STREAM_SWEEP_GRACE_MS = 60 * 60 * 1000;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const STREAM_PATH = new RegExp(`^(${UUID})/(${UUID})/(${UUID})\\.json\\.gz$`);

/**
 * The stream sweep: removes every object in the bucket older than the grace period that isn't the revision a stream
 * row names: superseded revisions, objects of failed uploads and what a purge left behind. Each user's objects are
 * checked in a worker transaction for that user, so the rows are read through `own_rows`; a path that isn't
 * `<user_id>/<activity_id>/<revision>.json.gz` belongs to nothing. Returns the number of objects removed. `now` is for
 * tests.
 */
export async function sweepStreams(db: Database, storage: Storage, now = Date.now()): Promise<number> {
  const byUser = new Map<string, { path: string; activityId: string; revision: string }[]>();
  const unknown: string[] = [];
  for (const { path, updatedAt } of await storage.listAll(STREAM_BUCKET)) {
    if (now - updatedAt.getTime() < STREAM_SWEEP_GRACE_MS) continue;
    const [, userId, activityId, revision] = STREAM_PATH.exec(path) ?? [];
    if (userId === undefined || activityId === undefined || revision === undefined) unknown.push(path);
    else byUser.set(userId, [...(byUser.get(userId) ?? []), { path, activityId, revision }]);
  }
  const stale = [...unknown];
  for (const [userId, objects] of byUser) {
    const current = await withWorkerTx(db, userId, async (tx) => {
      const { rows } = await tx.execute<{ key: string }>(
        sql`select activity_id || '/' || revision as key from app.activity_streams
            where activity_id = any(${`{${[...new Set(objects.map((o) => o.activityId))].join(',')}}`}::uuid[])`,
      );
      return new Set(rows.map((row) => row.key));
    });
    for (const object of objects) if (!current.has(`${object.activityId}/${object.revision}`)) stale.push(object.path);
  }
  if (stale.length > 0) await storage.remove(STREAM_BUCKET, stale);
  return stale.length;
}
