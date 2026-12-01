// FIT (Garmin, Wahoo, COROS and most other devices) through fit-file-parser, with CRC checks on.
import type { ActivitySport } from '@enduva/contracts';
import FitParser, { getFitGarminProductDisplayName } from 'fit-file-parser';

import { ImportError, label, type ParsedFile, type Sample, type SourceLap } from './parsed.js';

/** FIT files start with a 12- or 14-byte header whose bytes 8–11 are `.FIT`. */
export function looksLikeFit(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    (bytes[0] === 12 || bytes[0] === 14) &&
    String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!) === '.FIT'
  );
}

const MANUFACTURERS: Record<string, string> = { garmin: 'Garmin', wahoo_fitness: 'Wahoo', coros: 'COROS' };

/** FIT sport and sub-sport (profile names) → Enduva's sport and sub-type. */
export function fitSport(
  sport: unknown,
  subSport: unknown,
  poolLength: unknown,
): Pick<ParsedFile, 'sport' | 'subType'> {
  const sub = typeof subSport === 'string' && subSport !== 'generic' ? subSport : null;
  const subType = sub !== null && /^[a-z][a-z0-9_]{0,31}$/.test(sub) ? sub : null;
  const known: Record<string, ActivitySport> = {
    running: 'run',
    cycling: 'ride',
    e_biking: 'ride',
    hiking: 'hike',
    walking: 'hike',
    mountaineering: 'hike',
  };
  if (typeof sport === 'string' && sport in known) return { sport: known[sport]!, subType };
  if (sport === 'swimming') {
    const pool = sub === 'lap_swimming' || (sub !== 'open_water' && typeof poolLength === 'number');
    return { sport: pool ? 'swim_pool' : 'swim_open_water', subType: null };
  }
  throw new ImportError('unsupported_sport');
}

type Fields = Readonly<Record<string, unknown>>;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const time = (value: unknown): number | undefined => (value instanceof Date ? num(value.getTime()) : undefined);

/** The active lengths of a pool swim (idle lengths are rests), in order. */
function activeLengths(lengths: unknown): { startAt: number; durationS: number; speed: number | undefined }[] {
  const active = [];
  for (const length of (lengths ?? []) as Fields[]) {
    const startAt = time(length['start_time']);
    const durationS = num(length['total_elapsed_time']);
    if (length['length_type'] !== 'active' || startAt === undefined || durationS === undefined) continue;
    active.push({ startAt, durationS, speed: num(length['avg_speed']) });
  }
  return active.sort((a, b) => a.startAt - b.startAt);
}

/**
 * Pool swims are recorded as Length messages rather than records (Garmin's pool-swim encoding): a sample at the start
 * of the first length and one at the end of each active length, with the cumulative distance in pool lengths. They come
 * first, so in a second that also has a record the length's distance is kept.
 */
function poolLengthSamples(lengths: unknown, poolLengthM: number | undefined): Sample[] {
  const active = activeLengths(lengths);
  if (active.length === 0 || poolLengthM === undefined || poolLengthM <= 0) return [];
  const samples: Sample[] = [{ at: active[0]!.startAt, distance: 0 }];
  active.forEach((length, i) =>
    samples.push({
      at: length.startAt + length.durationS * 1000,
      distance: (i + 1) * poolLengthM,
      speed: length.speed,
    }),
  );
  return samples;
}

/** One `pool_length` lap per active length. */
function poolLengthLaps(lengths: unknown, poolLengthM: number | undefined): SourceLap[] {
  return activeLengths(lengths).map((length) => ({
    kind: 'pool_length' as const,
    startAt: length.startAt,
    durationS: length.durationS,
    distanceM: poolLengthM,
    avgSpeedMps: length.speed,
  }));
}

export async function parseFit(bytes: Uint8Array): Promise<ParsedFile> {
  if (!looksLikeFit(bytes)) throw new ImportError('invalid_file');
  let fit: Awaited<ReturnType<FitParser['parseAsync']>>;
  try {
    // `force: false` checks the header and file CRCs instead of recovering from damage; `strict` refuses truncated
    // records. Units are SI.
    fit = await new FitParser({
      force: false,
      strict: true,
      speedUnit: 'm/s',
      lengthUnit: 'm',
      mode: 'list',
    }).parseAsync(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as Buffer<ArrayBuffer>);
  } catch {
    // The parser rejects with a string or an Error that can quote file content: neither is passed on.
    throw new ImportError('invalid_file');
  }
  const fileId = (fit.file_ids?.[0] ?? {}) as Fields;
  if (fileId['type'] !== undefined && fileId['type'] !== 'activity') throw new ImportError('no_activity');
  // One file, one activity: a multisport file (triathlon legs and transitions) has a session per leg, each with its
  // own sport and totals. Until such files become several activities they are refused, not merged into one.
  if ((fit.sessions?.length ?? 0) > 1) throw new ImportError('multiple_sessions');
  const session = (fit.sessions?.[0] ?? {}) as Fields;
  const sportMesg = (fit.sports?.[0] ?? {}) as Fields;
  const { sport, subType } = fitSport(
    session['sport'] ?? sportMesg['sport'],
    session['sub_sport'] ?? sportMesg['sub_sport'],
    session['pool_length'],
  );
  const steps = sport === 'run' || sport === 'hike';

  const samples: Sample[] = sport === 'swim_pool' ? poolLengthSamples(fit.lengths, num(session['pool_length'])) : [];
  for (const record of (fit.records ?? []) as Fields[]) {
    const at = time(record['timestamp']);
    if (at === undefined) continue;
    const cadence = num(record['cadence']);
    samples.push({
      at,
      lat: num(record['position_lat']),
      lng: num(record['position_long']),
      altitude: num(record['enhanced_altitude']) ?? num(record['altitude']),
      distance: num(record['distance']),
      heartRate: num(record['heart_rate']),
      speed: num(record['enhanced_speed']) ?? num(record['speed']),
      // Running cadence is recorded per foot (strides per minute); the stream has steps per minute.
      cadence:
        cadence === undefined ? undefined : steps ? (cadence + (num(record['fractional_cadence']) ?? 0)) * 2 : cadence,
      power: num(record['power']),
    });
  }

  const laps: SourceLap[] = [];
  for (const lap of (fit.laps ?? []) as Fields[]) {
    const startAt = time(lap['start_time']);
    const durationS = num(lap['total_elapsed_time']);
    if (startAt === undefined || durationS === undefined) continue;
    laps.push({
      startAt,
      durationS,
      distanceM: num(lap['total_distance']),
      avgHeartRate: num(lap['avg_heart_rate']),
      avgSpeedMps: num(lap['enhanced_avg_speed']) ?? num(lap['avg_speed']),
    });
  }
  if (sport === 'swim_pool') laps.push(...poolLengthLaps(fit.lengths, num(session['pool_length'])));

  const cadence = num(session['avg_cadence']);
  const manufacturer = typeof fileId['manufacturer'] === 'string' ? fileId['manufacturer'] : undefined;
  const creator = ((fit.device_infos ?? []) as Fields[]).find((d) => d['device_index'] === 'creator');
  const product =
    label(creator?.['product_name']) ??
    (manufacturer === 'garmin' && typeof fileId['product'] === 'number'
      ? label(getFitGarminProductDisplayName(fileId['product']))
      : null);
  const serial = num(fileId['serial_number']);
  const created = time(fileId['time_created']);
  return {
    sport,
    subType,
    startAt: time(session['start_time']),
    samples,
    laps,
    totals: {
      durationS: num(session['total_elapsed_time']),
      movingTimeS: num(session['total_timer_time']),
      distanceM: num(session['total_distance']),
      elevationGainM: num(session['total_ascent']),
      avgHeartRate: num(session['avg_heart_rate']),
      maxHeartRate: num(session['max_heart_rate']),
      avgSpeedMps: num(session['enhanced_avg_speed']) ?? num(session['avg_speed']),
      maxSpeedMps: num(session['enhanced_max_speed']) ?? num(session['max_speed']),
      avgCadence: cadence === undefined ? undefined : steps ? cadence * 2 : cadence,
      energyKcal: num(session['total_calories']),
    },
    title: null,
    device: label([manufacturer && (MANUFACTURERS[manufacturer] ?? manufacturer), product].filter(Boolean).join(' ')),
    // The device and the moment it created the file identify the activity, whichever copy of the file arrives.
    externalId:
      manufacturer !== undefined && serial !== undefined && created !== undefined
        ? `fit:${manufacturer}:${serial}:${created / 1000}`
        : null,
    barometric: true,
  };
}
