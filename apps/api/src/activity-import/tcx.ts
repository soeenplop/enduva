// TCX (Garmin Training Center Database v2): the first activity, its laps and trackpoints, with speed, power and run
// cadence from the ActivityExtension.
import type { TNode } from 'txml/txml';

import { ImportError, label, type ParsedFile, type Sample, type SourceLap, type Totals } from './parsed.js';
import { sportFromSpeed, sportFromText } from './gpx.js';
import { at, child, children, decodeText, descendants, instant, number, text } from './xml.js';

const sum = (xs: readonly (number | undefined)[]) => {
  const present = xs.filter((x): x is number => x !== undefined);
  return present.length === 0 ? undefined : present.reduce((a, b) => a + b, 0);
};
const largest = (xs: readonly (number | undefined)[]) => {
  const present = xs.filter((x): x is number => x !== undefined);
  return present.length === 0 ? undefined : Math.max(...present);
};

/** A parsed `<TrainingCenterDatabase>` document. */
export function parseTcx(root: TNode): ParsedFile {
  const activity = at(root, 'Activities', 'Activity');
  if (activity === undefined) throw new ImportError('no_activity');

  const samples: Sample[] = [];
  const laps: SourceLap[] = [];
  const lapTotals: Record<'time' | 'distance' | 'kcal' | 'avgHr' | 'maxHr' | 'maxSpeed', number | undefined>[] = [];
  for (const lap of children(activity, 'Lap')) {
    for (const point of descendants(lap, 'Trackpoint')) {
      const time = instant(child(point, 'Time'));
      if (time === undefined) continue;
      const position = child(point, 'Position');
      const extensions = child(point, 'Extensions');
      const extension = (name: string) =>
        extensions === undefined ? undefined : number(descendants(extensions, name)[0]);
      const runCadence = extension('RunCadence');
      samples.push({
        at: time,
        lat: number(child(position, 'LatitudeDegrees')),
        lng: number(child(position, 'LongitudeDegrees')),
        altitude: number(child(point, 'AltitudeMeters')),
        distance: number(child(point, 'DistanceMeters')),
        heartRate: number(at(point, 'HeartRateBpm', 'Value')),
        speed: extension('Speed'),
        // Run cadence is per foot; the stream has steps per minute. `Cadence` is a bike's revolutions per minute.
        cadence: runCadence === undefined ? number(child(point, 'Cadence')) : runCadence * 2,
        power: extension('Watts'),
      });
    }
    const totals = {
      time: number(child(lap, 'TotalTimeSeconds')),
      distance: number(child(lap, 'DistanceMeters')),
      kcal: number(child(lap, 'Calories')),
      avgHr: number(at(lap, 'AverageHeartRateBpm', 'Value')),
      maxHr: number(at(lap, 'MaximumHeartRateBpm', 'Value')),
      maxSpeed: number(child(lap, 'MaximumSpeed')),
    };
    lapTotals.push(totals);
    const startAt = instant(lap.attributes['StartTime']);
    if (startAt !== undefined && totals.time !== undefined)
      laps.push({ startAt, durationS: totals.time, distanceM: totals.distance, avgHeartRate: totals.avgHr });
  }
  if (samples.length === 0) throw new ImportError('no_activity');
  samples.sort((a, b) => a.at - b.at);

  const timerS = sum(lapTotals.map((l) => l.time));
  const weightedHr = sum(
    lapTotals.map((l) => (l.avgHr === undefined || l.time === undefined ? undefined : l.avgHr * l.time)),
  );
  const hrTime = sum(lapTotals.map((l) => (l.avgHr === undefined ? undefined : l.time)));
  const totals: Totals = {
    movingTimeS: timerS,
    distanceM: sum(lapTotals.map((l) => l.distance)),
    avgHeartRate: weightedHr !== undefined && hrTime ? weightedHr / hrTime : undefined,
    maxHeartRate: largest(lapTotals.map((l) => l.maxHr)),
    maxSpeedMps: largest(lapTotals.map((l) => l.maxSpeed)),
    energyKcal: sum(lapTotals.map((l) => l.kcal)),
  };
  return {
    sport: sportFromText(activity.attributes['Sport'] ?? undefined) ?? sportFromSpeed(samples),
    subType: null,
    // The activity starts with its first lap, which may begin before the first trackpoint, so the stream's times and
    // the lap offsets share that start. Never after the first trackpoint, which would drop samples.
    startAt: laps.reduce((first, lap) => Math.min(first, lap.startAt), samples[0]!.at),
    samples,
    laps,
    totals,
    title: null,
    device: label(decodeText(text(at(activity, 'Creator', 'Name')))),
    externalId: null,
    barometric: false,
  };
}
