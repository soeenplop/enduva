import type { ActivityStream, EnduranceSport } from '../activity/stream.js';
import { hrTss, srpeLoad, sTss, type LoadMethod, type SessionLoad, type Thresholds } from './methods.js';
import { rTss } from './rtss.js';

/** Sports that carry training load: the endurance sports plus strength sessions. */
export type LoadSport = EnduranceSport | 'strength';

/** What is known about a session; every field except sport and duration is optional. */
export interface LoadSession {
  readonly sport: LoadSport;
  /** Elapsed time in seconds, including pauses. */
  readonly durationS: number;
  readonly movingTimeS?: number;
  readonly distanceM?: number;
  readonly avgHeartRate?: number;
  /** Session RPE on the CR10 scale. */
  readonly rpe?: number;
  readonly stream?: ActivityStream;
}

/** Methods tried per sport, best first (ADR-0006 → Choosing a method per session). */
export const METHOD_ORDER: Readonly<Record<LoadSport, readonly LoadMethod[]>> = {
  run: ['rtss', 'hrtss', 'srpe_if'],
  hike: ['hrtss', 'rtss', 'srpe_if'],
  ride: ['hrtss', 'srpe_if'],
  swim_pool: ['stss', 'hrtss', 'srpe_if'],
  swim_open_water: ['stss', 'hrtss', 'srpe_if'],
  other: ['hrtss', 'srpe_if'],
  strength: ['srpe_if'],
};

function byMethod(method: LoadMethod, session: LoadSession, thresholds: Thresholds): SessionLoad | null {
  const { sport, durationS } = session;
  switch (method) {
    case 'hrtss':
      return hrTss({ ...session, durationS: session.movingTimeS ?? durationS }, thresholds);
    case 'rtss':
      return sport === 'strength' || sport === 'other' ? null : rTss({ ...session, sport }, thresholds);
    case 'stss':
      return session.distanceM === undefined ? null : sTss(session.distanceM, durationS, thresholds);
    case 'srpe_if':
      return session.rpe === undefined ? null : srpeLoad(durationS, session.rpe);
  }
}

/**
 * Load of a session on the common scale: the first method in `METHOD_ORDER` that gives a value not marked as an
 * estimate, otherwise the first estimate. `null` when no method applies; the session then has no load (not zero).
 */
export function sessionLoad(session: LoadSession, thresholds: Thresholds): SessionLoad | null {
  let fallback: SessionLoad | null = null;
  for (const method of METHOD_ORDER[session.sport]) {
    const result = byMethod(method, session, thresholds);
    if (result && !result.isEstimate) return result;
    fallback ??= result;
  }
  return fallback;
}
