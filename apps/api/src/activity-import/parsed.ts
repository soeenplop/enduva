// What every file parser produces (`ParsedFile`), and how it becomes an activity with its stream (file import, task
// 1.4a). Pure functions without I/O.
import {
  type ActivityData,
  type ActivityImportError,
  type ActivityImportFormat,
  type ActivitySport,
  ACTIVITY_MAX_LAPS,
  ActivityData as ActivityDataSchema,
  STREAM_FORMAT,
  STREAM_MAX_SAMPLES,
  type ActivityStreamFile,
  streamChannels,
  type StreamChannel,
} from '@enduva/contracts';
import {
  type ActivityStream,
  cumulativeDistance,
  ELEVATION_SMOOTHING,
  elevationChange,
  MOVING_SPEED_THRESHOLD_MPS,
  movingTime,
} from '@enduva/domain';

import { isValidStream } from '../activities/stream-validation.js';

/** An import that can't become an activity. `code` is safe to store and log; the message never names file content. */
export class ImportError extends Error {
  override readonly name = 'ImportError';

  constructor(readonly code: ActivityImportError) {
    super(`Activity import failed: ${code}`);
  }
}

/** One recorded sample, in the stream's SI units (cadence in steps or revolutions per minute). */
export interface Sample {
  /** Epoch milliseconds. */
  readonly at: number;
  readonly lat?: number | undefined;
  readonly lng?: number | undefined;
  readonly altitude?: number | undefined;
  readonly distance?: number | undefined;
  readonly heartRate?: number | undefined;
  readonly speed?: number | undefined;
  readonly cadence?: number | undefined;
  readonly power?: number | undefined;
}

/** A lap as the file records it. */
export interface SourceLap {
  /** `device_lap` unless set: a lap the device or athlete marked. */
  readonly kind?: 'device_lap' | 'pool_length';
  /** Epoch milliseconds. */
  readonly startAt: number;
  readonly durationS: number;
  readonly distanceM?: number | undefined;
  readonly avgHeartRate?: number | undefined;
  readonly avgSpeedMps?: number | undefined;
}

/** Totals the file states itself (a FIT session, TCX laps); missing ones are derived from the stream. */
export type Totals = {
  readonly [
    K in
      | 'durationS'
      | 'movingTimeS'
      | 'distanceM'
      | 'elevationGainM'
      | 'avgHeartRate'
      | 'maxHeartRate'
      | 'avgSpeedMps'
      | 'maxSpeedMps'
      | 'avgCadence'
      | 'energyKcal'
  ]?: number | undefined;
};

export interface ParsedFile {
  readonly sport: ActivitySport;
  readonly subType: string | null;
  /** Epoch milliseconds; the first sample's time if the file doesn't say. */
  readonly startAt?: number | undefined;
  readonly samples: readonly Sample[];
  readonly laps: readonly SourceLap[];
  readonly totals: Totals;
  readonly title: string | null;
  readonly device: string | null;
  /** The source's own id of the activity, if it has a stable one (FIT: device serial and creation time). */
  readonly externalId: string | null;
  /** Altitude from a barometric altimeter (smoothed less) rather than GPS. */
  readonly barometric: boolean;
}

export interface ImportedActivity {
  readonly data: ActivityData;
  readonly stream: ActivityStreamFile;
}

const RANGES: Record<StreamChannel, readonly [min: number, max: number]> = {
  lat: [-90, 90],
  lng: [-180, 180],
  altitude: [-1000, 10_000],
  distance: [0, 1e9],
  heartRate: [1, 300],
  speed: [0, 1e9],
  cadence: [0, 1e9],
  power: [0, 1e9],
};

const MAX_TIME_S = 1e7;

/** The value if it is a finite number within the channel's range, else null (a dropout or a sensor's invalid value). */
function clean(channel: StreamChannel, value: number | undefined): number | null {
  const [min, max] = RANGES[channel];
  return value !== undefined && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

/**
 * The stream: samples at most one per second (the first of each second, ADR-0003: 1 Hz or per sample), `time` in
 * whole seconds since the start, samples before the start dropped. Out-of-range values become null, positions count
 * only with both coordinates, and a distance below an earlier one is dropped, so the result is always a valid
 * `ActivityStreamFile`.
 */
export function buildStream(samples: readonly Sample[], startAt: number): ActivityStreamFile {
  const sorted = [...samples].sort((a, b) => a.at - b.at);
  const time: number[] = [];
  const columns = Object.fromEntries(streamChannels.map((c) => [c, [] as (number | null)[]])) as Record<
    StreamChannel,
    (number | null)[]
  >;
  let lastDistance = -Infinity;
  for (const sample of sorted) {
    const t = Math.round((sample.at - startAt) / 1000);
    if (!(t >= 0) || t <= (time.at(-1) ?? -1)) continue;
    if (t > MAX_TIME_S || time.length === STREAM_MAX_SAMPLES) throw new ImportError('too_large');
    time.push(t);
    const lat = clean('lat', sample.lat);
    const lng = clean('lng', sample.lng);
    const located = lat !== null && lng !== null;
    columns.lat.push(located ? lat : null);
    columns.lng.push(located ? lng : null);
    let distance = clean('distance', sample.distance);
    if (distance !== null && distance < lastDistance) distance = null;
    if (distance !== null) lastDistance = distance;
    columns.distance.push(distance);
    for (const channel of ['altitude', 'heartRate', 'speed', 'cadence', 'power'] as const)
      columns[channel].push(clean(channel, sample[channel]));
  }
  if (time.length === 0) throw new ImportError('no_activity');
  const stream: Record<string, unknown> = { format: STREAM_FORMAT, time };
  for (const channel of streamChannels)
    if (columns[channel].some((value) => value !== null)) stream[channel] = columns[channel];
  return stream as ActivityStreamFile;
}

function values(column: ActivityStream['heartRate'], positive = false): number[] {
  return (column ?? []).filter((v): v is number => v !== null && (!positive || v > 0));
}

const mean = (xs: readonly number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
// Reduced, not spread: a stream has up to 100,000 values, beyond the engine's argument limit.
const max = (xs: readonly number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => (b > a ? b : a)));

/** The file's totals, with what it doesn't state derived from the stream (packages/domain). */
function totalsOf(
  file: ParsedFile,
  stream: ActivityStream,
  lapsEndS: number,
): { [K in keyof Totals]-?: number | null } {
  const { totals } = file;
  const minSpeedMps = MOVING_SPEED_THRESHOLD_MPS[file.sport];
  const distance = cumulativeDistance(stream);
  const distanceM = totals.distanceM ?? (distance === null ? null : distance.at(-1)! - distance[0]!);
  const movingTimeS = totals.movingTimeS ?? movingTime(stream, { minSpeedMps });
  const smoothing = file.barometric ? ELEVATION_SMOOTHING.barometric : ELEVATION_SMOOTHING.gps;
  return {
    // Elapsed time reaches the last sample or the end of the last lap, whichever is later.
    durationS: totals.durationS ?? Math.max(stream.time.at(-1)!, lapsEndS),
    movingTimeS,
    distanceM,
    elevationGainM: totals.elevationGainM ?? elevationChange(stream, smoothing)?.gainM ?? null,
    avgHeartRate: totals.avgHeartRate ?? mean(values(stream.heartRate)),
    maxHeartRate: totals.maxHeartRate ?? max(values(stream.heartRate)),
    avgSpeedMps: totals.avgSpeedMps ?? (distanceM !== null && movingTimeS > 0 ? distanceM / movingTimeS : null),
    maxSpeedMps: totals.maxSpeedMps ?? max(values(stream.speed)),
    avgCadence: totals.avgCadence ?? mean(values(stream.cadence, true)),
    energyKcal: totals.energyKcal ?? null,
  };
}

const round = (value: number | null, digits: number) =>
  value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits;

export interface ToActivityOptions {
  readonly format: ActivityImportFormat;
  /** IANA time zone the client reported when it asked for the upload; files carry an offset at most. */
  readonly timeZone: string;
  /** Hex SHA-256 of the file: the external id when the source has no stable one, so the same file imports once. */
  readonly contentHash: string;
}

/** The activity payload (as a sync upsert sends it) and its stream, both validated against the contracts. */
export function toActivity(file: ParsedFile, options: ToActivityOptions): ImportedActivity {
  if (file.samples.length === 0) throw new ImportError('no_activity');
  const startAt = file.startAt ?? file.samples.reduce((first, s) => (s.at < first ? s.at : first), Infinity);
  if (!Number.isFinite(startAt)) throw new ImportError('invalid_file');
  const stream = buildStream(file.samples, startAt);
  if (!isValidStream(stream)) throw new ImportError('invalid_file');
  // Pool lengths are left out before the limit refuses an activity: a long pool swim keeps its device laps.
  const laps =
    file.laps.length <= ACTIVITY_MAX_LAPS ? file.laps : file.laps.filter((lap) => lap.kind !== 'pool_length');
  if (laps.length > ACTIVITY_MAX_LAPS) throw new ImportError('too_large');
  const lapsEndS = laps.reduce((end, lap) => Math.max(end, (lap.startAt - startAt) / 1000 + lap.durationS), 0);
  const totals = totalsOf(file, stream as ActivityStream, lapsEndS);
  const parsed = ActivityDataSchema.safeParse({
    sport: file.sport,
    subType: file.subType,
    startedAt: new Date(startAt).toISOString(),
    timeZone: options.timeZone,
    durationS: round(totals.durationS, 1),
    movingTimeS: round(totals.movingTimeS, 1),
    distanceM: round(totals.distanceM, 1),
    elevationGainM: round(totals.elevationGainM, 1),
    avgHeartRate: round(totals.avgHeartRate, 0),
    maxHeartRate: round(totals.maxHeartRate, 0),
    avgSpeedMps: round(totals.avgSpeedMps, 3),
    maxSpeedMps: round(totals.maxSpeedMps, 3),
    avgCadence: round(totals.avgCadence, 0),
    energyKcal: round(totals.energyKcal, 0),
    title: file.title,
    source: options.format,
    externalId: file.externalId ?? `sha256:${options.contentHash}`,
    device: file.device,
    laps: laps.map((lap, index) => ({
      index,
      kind: lap.kind ?? 'device_lap',
      startOffsetS: Math.max(0, round((lap.startAt - startAt) / 1000, 1)!),
      durationS: round(lap.durationS, 1),
      distanceM: round(lap.distanceM ?? null, 1),
      avgHeartRate: round(lap.avgHeartRate ?? null, 0),
      avgSpeedMps: round(lap.avgSpeedMps ?? null, 3),
    })),
  });
  if (!parsed.success) throw new ImportError('invalid_file');
  return { data: parsed.data, stream };
}

/** A title or device name from the file: trimmed, at most 200 characters, null if empty. */
export function label(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 200);
  return trimmed === '' ? null : trimmed;
}
