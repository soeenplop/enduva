// GPX 1.0/1.1 tracks, with heart rate, cadence, power and speed from the common extensions (Garmin's
// TrackPointExtension and the unprefixed variants other apps write).
import type { ActivitySport } from '@enduva/contracts';
import { haversineMetres } from '@enduva/domain';

import { ImportError, label, type ParsedFile, type Sample } from './parsed.js';
import type { TNode } from 'txml/txml';

import { at, child, decodeText, descendants, instant, number, text } from './xml.js';

/** The sport a free-text type names (`<trk><type>`, TCX `Sport`), or undefined. */
export function sportFromText(value: string | undefined): ActivitySport | undefined {
  if (value === undefined) return undefined;
  if (/run|jog/i.test(value)) return 'run';
  if (/bik|cycl|ride|biking/i.test(value)) return 'ride';
  if (/hik|walk|trek/i.test(value)) return 'hike';
  if (/swim/i.test(value)) return 'swim_open_water';
  return undefined;
}

/**
 * The sport by average speed, for files that don't name one: above 15 km/h a ride, below 6 km/h a hike, else a run.
 * The user can change it afterwards.
 */
export function sportFromSpeed(samples: readonly Sample[]): ActivitySport {
  let metres = 0;
  let previous: Sample | undefined;
  for (const sample of samples) {
    if (sample.lat === undefined || sample.lng === undefined) continue;
    if (previous !== undefined) metres += haversineMetres(previous.lat!, previous.lng!, sample.lat, sample.lng);
    previous = sample;
  }
  const seconds = (samples.at(-1)!.at - samples[0]!.at) / 1000;
  const speed = seconds > 0 ? metres / seconds : 0;
  return speed > 15 / 3.6 ? 'ride' : speed < 6 / 3.6 ? 'hike' : 'run';
}

/** A parsed `<gpx>` document. */
export function parseGpx(root: TNode): ParsedFile {
  const samples: Sample[] = [];
  for (const point of descendants(root, 'trkpt')) {
    const time = instant(child(point, 'time'));
    if (time === undefined) continue;
    const extensions = child(point, 'extensions');
    const extension = (name: string) =>
      extensions === undefined ? undefined : number(descendants(extensions, name)[0]);
    samples.push({
      at: time,
      lat: number(point.attributes['lat']),
      lng: number(point.attributes['lon']),
      altitude: number(child(point, 'ele')),
      heartRate: extension('hr') ?? extension('heartrate'),
      speed: extension('speed'),
      cadence: extension('cad') ?? extension('cadence'),
      power: extension('power') ?? extension('PowerInWatts'),
    });
  }
  // Routes and waypoints have no times: nothing was recorded.
  if (samples.length === 0) throw new ImportError('no_activity');
  samples.sort((a, b) => a.at - b.at);
  const track = child(root, 'trk');
  const sport = sportFromText(text(child(track, 'type'))) ?? sportFromSpeed(samples);
  const steps = sport === 'run' || sport === 'hike';
  return {
    sport,
    subType: null,
    startAt: undefined,
    // Garmin and Strava write running cadence per foot; the stream has steps per minute.
    samples: steps
      ? samples.map((s) => ({ ...s, cadence: s.cadence === undefined ? undefined : s.cadence * 2 }))
      : samples,
    laps: [],
    totals: {},
    title: label(decodeText(text(child(track, 'name')) ?? text(at(root, 'metadata', 'name')))),
    device: null,
    externalId: null,
    barometric: false,
  };
}
