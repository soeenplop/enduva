// Generates the synthetic activity streams in this directory. No real person or route is involved: positions are
// dead-reckoned from made-up start points, and all noise comes from a seeded PRNG, so the output is reproducible.
// Each fixture stores the noise-free `truth` it was generated from, so tests can check the metrics against it.
//
// Usage: node packages/domain/test/fixtures/generate.mjs
import { writeFileSync } from 'node:fs';

/** mulberry32: small seeded PRNG, uniform in [0, 1). */
function prng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Box-Muller transform for normally distributed noise.
  const gauss = (sigma) => sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return { next, gauss };
}

const M_PER_DEG = 111_320;

/** Builds a stream sample by sample. `move` advances the true position along `heading` (radians, 0 = north). */
function track(lat0, lng0) {
  const cols = {};
  let lat = lat0;
  let lng = lng0;
  return {
    cols,
    move(metres, heading) {
      lat += (metres * Math.cos(heading)) / M_PER_DEG;
      lng += (metres * Math.sin(heading)) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
    },
    /** Position with `jitterM` of white GPS noise per axis. */
    fix(rng, jitterM) {
      return [
        lat + rng.gauss(jitterM) / M_PER_DEG,
        lng + rng.gauss(jitterM) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180)),
      ];
    },
    push(sample) {
      for (const [key, value] of Object.entries(sample)) (cols[key] ??= []).push(value);
    },
  };
}

const round = (value, digits) => (value === null ? null : Number(value.toFixed(digits)));
const approach = (current, target, tauS, dtS) => current + (target - current) * (1 - Math.exp(-dtS / tauS));

/** Positive and negative altitude change of a noise-free profile. */
function gainLoss(profile) {
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < profile.length; i++) {
    const d = profile[i] - profile[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  return { elevationGainM: round(gain, 1), elevationLossM: round(loss, 1) };
}

/** Run with a recorded stop (traffic light), an auto-pause gap, a GPS dropout and a heart-rate dropout. */
function run() {
  const rng = prng(1);
  const tr = track(47.1, 8.2);
  const profile = [];
  let t = 0;
  let dist = 0;
  let hr = 95;
  let movingS = 0;
  const phases = [
    ['run', 600],
    ['stand', 60],
    ['run', 600],
    ['gap', 90],
    ['run', 540],
  ];
  for (const [kind, duration] of phases) {
    if (kind === 'gap') {
      t += duration;
      continue;
    }
    for (let s = 0; s < duration; s++, t++) {
      const running = kind === 'run';
      const speed = running ? 3 + 0.3 * Math.sin(t / 120) + rng.gauss(0.05) : 0;
      if (running && t > 0) {
        dist += speed;
        movingS += 1;
        tr.move(speed, 0.6 + t * 0.002);
      }
      hr = approach(hr, running ? 152 : 110, 30, 1);
      const alt = 420 + 8 * Math.sin(dist / 600);
      profile.push(alt);
      const gpsLost = t >= 1500 && t < 1510;
      const [lat, lng] = gpsLost ? [null, null] : tr.fix(rng, 1);
      tr.push({
        time: t,
        lat: round(lat, 7),
        lng: round(lng, 7),
        altitude: round(alt + rng.gauss(0.2), 1),
        distance: round(dist, 1),
        heartRate: t >= 1700 && t < 1705 ? null : Math.round(hr + rng.gauss(1)),
        speed: round(speed, 2),
        cadence: running ? Math.round(172 + rng.gauss(2)) : 0,
      });
    }
  }
  const elapsedS = t - 1;
  return {
    description:
      'Synthetic 1 Hz run: 60 s recorded stop at 600 s, 90 s auto-pause gap at 1260 s, GPS dropout 1500-1509 s, heart-rate dropout 1700-1704 s.',
    sport: 'run',
    truth: { distanceM: round(dist, 1), elapsedS, movingS, ...gainLoss(profile) },
    stream: tr.cols,
  };
}

/** Ride over a 3 km, 120 m hill with barometric altitude, power and a 30 s stop. */
function ride() {
  const rng = prng(2);
  const tr = track(46.8, 7.4);
  const profile = [];
  let dist = 0;
  let movingS = 0;
  let hr = 100;
  for (let t = 0; t < 2400; t++) {
    const stopped = t >= 1200 && t < 1230;
    const hill = dist > 6000 && dist < 9000 ? Math.sin(((dist - 6000) / 3000) * Math.PI) : 0;
    const speed = stopped ? 0 : 8.5 + 1.5 * Math.sin(t / 200) - 3 * Math.max(0, hill) + rng.gauss(0.1);
    if (!stopped && t > 0) {
      dist += speed;
      movingS += 1;
      tr.move(speed, 2 + Math.sin(t / 400));
    }
    hr = approach(hr, stopped ? 115 : 140 + 20 * Math.max(0, hill), 40, 1);
    const alt = 510 + 120 * hill * hill;
    profile.push(alt);
    const [lat, lng] = tr.fix(rng, 1);
    tr.push({
      time: t,
      lat: round(lat, 7),
      lng: round(lng, 7),
      altitude: round(alt + rng.gauss(0.3), 1),
      distance: round(dist, 1),
      heartRate: Math.round(hr + rng.gauss(1)),
      speed: round(speed, 2),
      cadence: stopped ? 0 : Math.round(88 + rng.gauss(3)),
      power: stopped ? 0 : Math.round(190 + 80 * Math.max(0, hill) + rng.gauss(15)),
    });
  }
  return {
    description: 'Synthetic 1 Hz ride over a 120 m hill with a 30 s stop at 1200 s.',
    sport: 'ride',
    truth: { distanceM: round(dist, 1), elapsedS: 2399, movingS, ...gainLoss(profile) },
    stream: tr.cols,
  };
}

/**
 * GPX-like hike sampled every 2 s: no device distance or speed, GPS altitude with correlated noise
 * (σ ≈ 4.6 m), a 5 min break with position jitter, and a GPS dropout.
 */
function hike() {
  const rng = prng(3);
  const tr = track(46.5, 9.8);
  const profile = [];
  let dist = 0;
  let movingS = 0;
  let altNoise = 0;
  let hr = 90;
  const total = 5400;
  for (let t = 0; t < total; t += 2) {
    const resting = t >= 2700 && t < 3000;
    const climb = Math.sin((Math.PI * dist) / 4400);
    const alt = 900 + 400 * Math.sin(Math.min(1, dist / 4400) * Math.PI) + 10 * Math.sin(dist / 80);
    const speed = resting ? 0 : 1.1 - 0.3 * Math.max(0, climb) + rng.gauss(0.05);
    if (!resting && t > 0) {
      dist += speed * 2;
      movingS += 2;
      tr.move(speed * 2, Math.sin(t / 900) * 2);
    }
    profile.push(alt);
    altNoise = 0.9 * altNoise + rng.gauss(2);
    hr = approach(hr, resting ? 95 : 125 + 15 * Math.max(0, climb), 40, 2);
    const gpsLost = t >= 4000 && t < 4020;
    const [lat, lng] = gpsLost ? [null, null] : tr.fix(rng, 1);
    tr.push({
      time: t,
      lat: round(lat, 7),
      lng: round(lng, 7),
      altitude: gpsLost ? null : round(alt + altNoise, 1),
      heartRate: Math.round(hr + rng.gauss(1)),
    });
  }
  return {
    description:
      'Synthetic GPX-like hike at 0.5 Hz: no distance column, noisy GPS altitude, 300 s break at 2700 s, GPS dropout 4000-4018 s.',
    sport: 'hike',
    truth: { distanceM: round(dist, 1), elapsedS: total - 2, movingS, ...gainLoss(profile) },
    stream: tr.cols,
  };
}

/** 25 m pool, 20 lengths with a 20 s rest after every fourth, sparse heart rate, no GPS. */
function swimPool() {
  const rng = prng(4);
  const tr = track(0, 0);
  const lengths = [];
  let t = 0;
  let dist = 0;
  let hr = 110;
  const sample = (swimming) => {
    hr = approach(hr, swimming ? 145 : 125, 20, 1);
    // A watch measures heart rate only every few seconds underwater.
    tr.push({ time: t, distance: round(dist, 1), heartRate: t % 7 === 0 ? Math.round(hr) : null });
  };
  sample(false);
  for (let n = 0; n < 20; n++) {
    const duration = 28 + Math.floor(rng.next() * 7);
    lengths.push({ startS: t, endS: t + duration });
    for (let s = 0; s < duration; s++) {
      t += 1;
      dist += 25 / duration;
      sample(true);
    }
    if (n % 4 === 3 && n < 19) {
      for (let s = 0; s < 20; s++) {
        t += 1;
        sample(false);
      }
    }
  }
  const movingS = lengths.reduce((sum, l) => sum + l.endS - l.startS, 0);
  return {
    description:
      'Synthetic 1 Hz pool swim: 20 x 25 m lengths, 20 s rest after every fourth length, heart rate every 7 s.',
    sport: 'swim_pool',
    truth: { distanceM: 500, elapsedS: t, movingS },
    lengths,
    stream: tr.cols,
  };
}

/** One line per key and per stream column keeps the files diffable without an entry per line. */
function serialise(fixture) {
  const { stream, ...meta } = fixture;
  const head = Object.entries(meta).map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  const cols = Object.entries(stream).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
  return `{\n${head.join(',\n')},\n  "stream": {\n${cols.join(',\n')}\n  }\n}\n`;
}

for (const [name, build] of Object.entries({ run, ride, hike, 'swim-pool': swimPool })) {
  writeFileSync(new URL(`${name}.json`, import.meta.url), serialise(build()));
}
