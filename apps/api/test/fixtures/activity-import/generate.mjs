// Generates the synthetic activity-import fixtures in this folder (see README.md). Deterministic: running it again
// produces byte-identical files. `node apps/api/test/fixtures/activity-import/generate.mjs`
import { writeFileSync } from 'node:fs';

import { FitBaseType as T, FitEncoder } from 'fit-file-parser/encoder';

const out = (name) => new URL(name, import.meta.url);
const START = Date.parse('2026-06-01T06:00:00Z');
const LAT0 = 52.5145;
const LNG0 = 13.35;

/** A loop of radius `r` metres around (LAT0, LNG0); `d` metres along it. */
function position(d, r = 600) {
  const a = d / r;
  return [LAT0 + (r * Math.sin(a)) / 111_320, LNG0 + (r * Math.cos(a)) / (111_320 * Math.cos((LAT0 * Math.PI) / 180))];
}

/**
 * Samples every `step(t)` seconds for `durationS`, skipping the `pause` window (no samples, timer stopped).
 * `speed(t)` in m/s.
 */
function track({ durationS, speed, step = () => 1, pause }) {
  const samples = [];
  let d = 0;
  let last = 0;
  for (let t = 0; t <= durationS; t += step(t)) {
    if (pause && t > pause[0] && t < pause[1]) continue;
    if (!(pause && last <= pause[0] && t >= pause[1])) d += speed(t) * (t - last);
    last = t;
    const [lat, lng] = position(d);
    samples.push({
      t,
      d,
      v: speed(t),
      lat,
      lng,
      alt: 40 + 6 * Math.sin(d / 350),
      hr: Math.round(105 + 45 * (1 - Math.exp(-t / 240)) + 3 * Math.sin(t / 17)),
    });
  }
  return samples;
}

// FIT ---------------------------------------------------------------------------------------------------------------

const fitTime = (offsetS) => FitEncoder.toFitTimestamp(new Date(START + offsetS * 1000));
const semicircles = (deg) => Math.round((deg * 2 ** 31) / 180);
const u8 = (number, value) => ({ number, size: 1, baseType: T.Uint8, value });
const en = (number, value) => ({ number, size: 1, baseType: T.Enum, value });
const u16 = (number, value) => ({ number, size: 2, baseType: T.Uint16, value });
const u32 = (number, value) => ({ number, size: 4, baseType: T.Uint32, value });
const s32 = (number, value) => ({ number, size: 4, baseType: T.Sint32, value });
const u32z = (number, value) => ({ number, size: 4, baseType: T.Uint32z, value });
const str = (number, value) => {
  const bytes = FitEncoder.string(value);
  return { number, size: bytes.byteLength, baseType: T.String, value: bytes };
};

const MESG = { fileId: 0, sport: 12, session: 18, lap: 19, record: 20, event: 21, deviceInfo: 23, activity: 34 };
const SPORT = { running: 1, cycling: 2 };
const SUB_SPORT = { generic: 0, trail: 3, road: 7 };

function summary(samples, from, to) {
  const part = samples.filter((s) => s.t >= from && s.t <= to);
  const hr = part.map((s) => s.hr);
  return {
    distance: part.at(-1).d - part[0].d,
    avgHr: Math.round(hr.reduce((a, b) => a + b, 0) / hr.length),
    maxHr: Math.max(...hr),
    maxSpeed: Math.max(...part.map((s) => s.v)),
  };
}

/**
 * One FIT activity file as the manufacturer's devices lay it out: file_id, (device_info), sport, timer events, records,
 * laps, session, activity. `record(sample)` returns the record's fields.
 */
function fitActivity({ manufacturer, product, serial, productName, sport, subSport, samples, laps, pause, record }) {
  const enc = new FitEncoder({ profileVersion: 21188 });
  const end = samples.at(-1).t;
  const paused = pause ? pause[1] - pause[0] : 0;
  enc.writeMessage(MESG.fileId, [
    en(0, 4), // activity
    u16(1, manufacturer),
    u16(2, product),
    u32z(3, serial),
    u32(4, fitTime(0)),
  ]);
  if (productName)
    enc.writeMessage(MESG.deviceInfo, [u32(253, fitTime(0)), u8(0, 0), u16(2, manufacturer), str(27, productName)], 1);
  enc.writeMessage(MESG.sport, [en(0, sport), en(1, subSport)], 2);
  enc.writeMessage(MESG.event, [u32(253, fitTime(0)), en(0, 0), en(1, 0)], 3);
  for (const s of samples) {
    if (pause && s.t >= pause[1] && samples[samples.indexOf(s) - 1].t <= pause[0]) {
      enc.writeMessage(MESG.event, [u32(253, fitTime(pause[0])), en(0, 0), en(1, 4)], 3);
      enc.writeMessage(MESG.event, [u32(253, fitTime(pause[1])), en(0, 0), en(1, 0)], 3);
    }
    enc.writeMessage(MESG.record, [u32(253, fitTime(s.t)), ...record(s)], 4);
  }
  enc.writeMessage(MESG.event, [u32(253, fitTime(end)), en(0, 0), en(1, 4)], 3);
  laps.forEach(([from, to], index) => {
    const lap = summary(samples, from, to);
    const lapPause = pause && from <= pause[0] && to >= pause[1] ? paused : 0;
    enc.writeMessage(
      MESG.lap,
      [
        u32(253, fitTime(to)),
        u16(254, index),
        en(0, 9), // lap
        en(1, 1), // stop
        u32(2, fitTime(from)),
        u32(7, Math.round((to - from) * 1000)),
        u32(8, Math.round((to - from - lapPause) * 1000)),
        u32(9, Math.round(lap.distance * 100)),
        u16(13, Math.round((lap.distance / (to - from - lapPause)) * 1000)),
        u16(14, Math.round(lap.maxSpeed * 1000)),
        u8(15, lap.avgHr),
        u8(16, lap.maxHr),
        en(24, 0), // manual
        en(25, sport),
      ],
      5,
    );
  });
  const total = summary(samples, 0, end);
  enc.writeMessage(
    MESG.session,
    [
      u32(253, fitTime(end)),
      u16(254, 0),
      en(0, 8), // session
      en(1, 1), // stop
      u32(2, fitTime(0)),
      s32(3, semicircles(samples[0].lat)),
      s32(4, semicircles(samples[0].lng)),
      en(5, sport),
      en(6, subSport),
      u32(7, end * 1000),
      u32(8, (end - paused) * 1000),
      u32(9, Math.round(total.distance * 100)),
      u16(11, Math.round(total.distance / 16)),
      u16(14, Math.round((total.distance / (end - paused)) * 1000)),
      u16(15, Math.round(total.maxSpeed * 1000)),
      u8(16, total.avgHr),
      u8(17, total.maxHr),
      u16(22, 24),
      u16(25, 0),
      u16(26, laps.length),
    ],
    6,
  );
  enc.writeMessage(
    MESG.activity,
    [
      u32(253, fitTime(end)),
      u32(0, (end - paused) * 1000),
      u16(1, 1),
      en(2, 0),
      en(3, 26),
      en(4, 1),
      u32(5, fitTime(end) + 7200),
    ],
    7,
  );
  return enc.close();
}

const altitude = (m) => Math.round((m + 500) * 5);

// Garmin Forerunner: run, 1 Hz, enhanced speed and altitude, five 1 km device laps.
{
  const samples = track({ durationS: 1500, speed: (t) => 3.3 + 0.25 * Math.sin(t / 90) });
  const laps = [];
  let from = 0;
  for (let km = 1; ; km++) {
    const at = samples.find((s) => s.d >= km * 1000);
    if (!at) break;
    laps.push([from, at.t]);
    from = at.t;
  }
  if (from < samples.at(-1).t) laps.push([from, samples.at(-1).t]);
  writeFileSync(
    out('garmin-forerunner-run.fit'),
    fitActivity({
      manufacturer: 1,
      product: 4315,
      serial: 3_400_000_001,
      productName: 'Forerunner',
      sport: SPORT.running,
      subSport: SUB_SPORT.generic,
      samples,
      laps,
      record: (s) => [
        s32(0, semicircles(s.lat)),
        s32(1, semicircles(s.lng)),
        u8(3, s.hr),
        u8(4, 86 + Math.round(2 * Math.sin(s.t / 30))), // strides per minute: half the steps
        u32(5, Math.round(s.d * 100)),
        u32(73, Math.round(s.v * 1000)),
        u32(78, altitude(s.alt)),
      ],
    }),
  );
}

// Wahoo ELEMNT: road ride, 1 Hz, plain speed and altitude, power, a 90 s pause with the timer stopped.
{
  const pause = [420, 510];
  const samples = track({ durationS: 1200, speed: (t) => 8 + 1.5 * Math.sin(t / 60), pause });
  writeFileSync(
    out('wahoo-elemnt-ride.fit'),
    fitActivity({
      manufacturer: 32,
      product: 31,
      serial: 1_200_345,
      sport: SPORT.cycling,
      subSport: SUB_SPORT.road,
      samples,
      laps: [[0, 1200]],
      pause,
      record: (s) => [
        s32(0, semicircles(s.lat)),
        s32(1, semicircles(s.lng)),
        u16(2, altitude(s.alt)),
        u8(3, s.hr),
        u8(4, 88),
        u32(5, Math.round(s.d * 100)),
        u16(6, Math.round(s.v * 1000)),
        u16(7, Math.round(190 + 40 * Math.sin(s.t / 45))),
      ],
    }),
  );
}

// COROS: trail run with smart recording (a sample every 1–3 s), two laps.
{
  const samples = track({ durationS: 900, speed: (t) => 2.8 + 0.4 * Math.sin(t / 50), step: (t) => 1 + (t % 3) });
  writeFileSync(
    out('coros-pace-trail-run.fit'),
    fitActivity({
      manufacturer: 294,
      product: 841,
      serial: 77_001,
      sport: SPORT.running,
      subSport: SUB_SPORT.trail,
      samples,
      laps: [
        [0, samples.find((s) => s.t >= 450).t],
        [samples.find((s) => s.t >= 450).t, samples.at(-1).t],
      ],
      record: (s) => [
        s32(0, semicircles(s.lat)),
        s32(1, semicircles(s.lng)),
        u16(2, altitude(s.alt)),
        u8(3, s.hr),
        u8(4, 82),
        u32(5, Math.round(s.d * 100)),
        u16(6, Math.round(s.v * 1000)),
      ],
    }),
  );
}

// Garmin pool swim: 25 m pool, no records at all, only Length messages (active lengths and two idle rests), as
// Garmin encodes pool swims; two laps and a session with the pool length.
{
  const enc = new FitEncoder({ profileVersion: 21188 });
  enc.writeMessage(MESG.fileId, [en(0, 4), u16(1, 1), u16(2, 4315), u32z(3, 3_400_000_002), u32(4, fitTime(0))]);
  enc.writeMessage(MESG.sport, [en(0, 5), en(1, 17)], 2); // swimming, lap_swimming
  enc.writeMessage(MESG.event, [u32(253, fitTime(0)), en(0, 0), en(1, 0)], 3);
  const lengths = [];
  let t = 0;
  for (let i = 0; i < 22; i++) {
    const rest = i === 10 || i === 21;
    const duration = rest ? 45 : 28 + (i % 4);
    lengths.push({ start: t, duration, active: !rest });
    t += duration;
  }
  lengths.forEach((l, index) =>
    enc.writeMessage(
      101,
      [
        u32(253, fitTime(l.start + l.duration)),
        u16(254, index),
        en(0, 28), // length
        en(1, 1), // stop
        u32(2, fitTime(l.start)),
        u32(3, l.duration * 1000),
        u32(4, l.duration * 1000),
        u16(6, l.active ? Math.round((25 / l.duration) * 1000) : 0),
        en(12, l.active ? 1 : 0), // length_type: active or idle
      ],
      8,
    ),
  );
  const active = lengths.filter((l) => l.active).length;
  const lapEnd = lengths[10].start + lengths[10].duration;
  [
    [0, lapEnd, 10],
    [lapEnd, t, active - 10],
  ].forEach(([from, to, count], index) =>
    enc.writeMessage(
      MESG.lap,
      [
        u32(253, fitTime(to)),
        u16(254, index),
        en(0, 9),
        en(1, 1),
        u32(2, fitTime(from)),
        u32(7, (to - from) * 1000),
        u32(8, (to - from) * 1000),
        u32(9, count * 25 * 100),
        en(24, 0),
        en(25, 5),
      ],
      5,
    ),
  );
  enc.writeMessage(MESG.event, [u32(253, fitTime(t)), en(0, 0), en(1, 4)], 3);
  enc.writeMessage(
    MESG.session,
    [
      u32(253, fitTime(t)),
      u16(254, 0),
      en(0, 8),
      en(1, 1),
      u32(2, fitTime(0)),
      en(5, 5),
      en(6, 17),
      u32(7, t * 1000),
      u32(8, t * 1000),
      u32(9, active * 25 * 100),
      u16(26, 2),
      u16(44, 2500), // pool_length: 25 m
    ],
    6,
  );
  enc.writeMessage(
    MESG.activity,
    [u32(253, fitTime(t)), u32(0, t * 1000), u16(1, 1), en(2, 0), en(3, 26), en(4, 1)],
    7,
  );
  writeFileSync(out('garmin-pool-swim.fit'), enc.close());
}

// GPX and TCX -------------------------------------------------------------------------------------------------------

const iso = (offsetS) => new Date(START + offsetS * 1000).toISOString().replace('.000Z', 'Z');
const fixed = (n, digits) => n.toFixed(digits);

// GPX 1.1 with Garmin's TrackPointExtension (heart rate, cadence): a hike, a point every 2 s, no device distance.
{
  const samples = track({ durationS: 1200, speed: () => 1.3, step: () => 2 });
  const points = samples
    .map(
      (s) => `      <trkpt lat="${fixed(s.lat, 7)}" lon="${fixed(s.lng, 7)}">
        <ele>${fixed(s.alt, 1)}</ele>
        <time>${iso(s.t)}</time>
        <extensions>
          <gpxtpx:TrackPointExtension>
            <gpxtpx:hr>${s.hr - 20}</gpxtpx:hr>
            <gpxtpx:cad>52</gpxtpx:cad>
          </gpxtpx:TrackPointExtension>
        </extensions>
      </trkpt>`,
    )
    .join('\n');
  writeFileSync(
    out('hike.gpx'),
    `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Enduva fixture generator" xmlns="http://www.topografix.com/GPX/1/1"
  xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata>
    <time>${iso(0)}</time>
  </metadata>
  <trk>
    <name>Evening hike &amp; view</name>
    <type>hiking</type>
    <trkseg>
${points}
    </trkseg>
  </trk>
</gpx>
`,
  );
}

// TCX (Garmin Training Center v2) with ActivityExtension speed and run cadence: a run with two laps.
{
  const samples = track({ durationS: 600, speed: (t) => 3 + 0.2 * Math.sin(t / 40) });
  const lapOf = (from, to) => {
    const part = samples.filter((s) => s.t >= from && s.t < to);
    const lap = summary(samples, from, Math.min(to, samples.at(-1).t));
    const trackpoints = part
      .map(
        (s) => `          <Trackpoint>
            <Time>${iso(s.t)}</Time>
            <Position>
              <LatitudeDegrees>${fixed(s.lat, 7)}</LatitudeDegrees>
              <LongitudeDegrees>${fixed(s.lng, 7)}</LongitudeDegrees>
            </Position>
            <AltitudeMeters>${fixed(s.alt, 1)}</AltitudeMeters>
            <DistanceMeters>${fixed(s.d, 1)}</DistanceMeters>
            <HeartRateBpm><Value>${s.hr}</Value></HeartRateBpm>
            <Extensions>
              <ns3:TPX>
                <ns3:Speed>${fixed(s.v, 3)}</ns3:Speed>
                <ns3:RunCadence>85</ns3:RunCadence>
              </ns3:TPX>
            </Extensions>
          </Trackpoint>`,
      )
      .join('\n');
    return `      <Lap StartTime="${iso(from)}">
        <TotalTimeSeconds>${Math.min(to, samples.at(-1).t) - from}</TotalTimeSeconds>
        <DistanceMeters>${fixed(lap.distance, 1)}</DistanceMeters>
        <MaximumSpeed>${fixed(lap.maxSpeed, 3)}</MaximumSpeed>
        <Calories>${Math.round(lap.distance / 16)}</Calories>
        <AverageHeartRateBpm><Value>${lap.avgHr}</Value></AverageHeartRateBpm>
        <MaximumHeartRateBpm><Value>${lap.maxHr}</Value></MaximumHeartRateBpm>
        <Intensity>Active</Intensity>
        <TriggerMethod>Manual</TriggerMethod>
        <Track>
${trackpoints}
        </Track>
      </Lap>`;
  };
  writeFileSync(
    out('run.tcx'),
    `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
  xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
  <Activities>
    <Activity Sport="Running">
      <Id>${iso(0)}</Id>
${lapOf(0, 300)}
${lapOf(300, 601)}
      <Creator xsi:type="Device_t" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
        <Name>Forerunner</Name>
      </Creator>
    </Activity>
  </Activities>
</TrainingCenterDatabase>
`,
  );
}
