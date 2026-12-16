import type { ActivityStream, EnduranceSport } from '../activity/stream.js';
import { hrTss, srpeLoad, sTss, type LoadMethod, type SessionLoad, type Thresholds } from './methods.js';
import { rTss } from './rtss.js';
import type { Sex } from '../nutrition/energy.js';
import { type LoadModel, toTrimpScale, trimpExp } from './trimp.js';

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

/**
 * Methods tried per sport under the TSS model, best first (ADR-0006 → Choosing a method per session). Heart rate comes
 * first for runs too (#699): pace-based rTSS misjudges trails and hills, so it is the fallback without heart rate.
 */
export const METHOD_ORDER: Readonly<Record<LoadSport, readonly LoadMethod[]>> = {
  run: ['hrtss', 'rtss', 'srpe_if'],
  hike: ['hrtss', 'rtss', 'srpe_if'],
  ride: ['hrtss', 'srpe_if'],
  swim_pool: ['stss', 'hrtss', 'srpe_if'],
  swim_open_water: ['stss', 'hrtss', 'srpe_if'],
  other: ['hrtss', 'srpe_if'],
  strength: ['srpe_if'],
};

/** The order under a model: TRIMP^exp takes hrTSS's place, and the other methods are converted to its scale. */
export function methodOrder(sport: LoadSport, model: LoadModel): readonly LoadMethod[] {
  const order = METHOD_ORDER[sport];
  return model === 'tss' ? order : order.map((method) => (method === 'hrtss' ? 'trimp' : method));
}

/** How a session is scored: the user's load model and, for TRIMP^exp, their sex. */
export interface LoadOptions {
  readonly model?: LoadModel;
  readonly sex?: Sex | null;
}

function byMethod(
  method: LoadMethod,
  session: LoadSession,
  thresholds: Thresholds,
  sex?: Sex | null,
): SessionLoad | null {
  const { sport, durationS } = session;
  const hrDurationS = session.movingTimeS ?? durationS;
  switch (method) {
    case 'trimp':
      return trimpExp({ ...session, durationS: hrDurationS }, thresholds, sex);
    case 'hrtss':
      return hrTss({ ...session, durationS: hrDurationS }, thresholds);
    case 'rtss':
      return sport === 'strength' || sport === 'other' ? null : rTss({ ...session, sport }, thresholds);
    case 'stss':
      return session.distanceM === undefined ? null : sTss(session.distanceM, durationS, thresholds);
    case 'srpe_if':
      return session.rpe === undefined ? null : srpeLoad(durationS, session.rpe);
  }
}

/**
 * Load of a session on the user's model (`tss` unless given): the first method in its order that gives a value not
 * marked as an estimate, otherwise the first estimate. Under TRIMP^exp a method without heart rate is converted to the
 * TRIMP scale (`toTrimpScale`). `null` when no method applies; the session then has no load (not zero).
 */
export function sessionLoad(
  session: LoadSession,
  thresholds: Thresholds,
  options: LoadOptions = {},
): SessionLoad | null {
  const model = options.model ?? 'tss';
  let fallback: SessionLoad | null = null;
  for (const method of methodOrder(session.sport, model)) {
    let result = byMethod(method, session, thresholds, options.sex);
    if (result && model === 'trimp' && method !== 'trimp') {
      result = toTrimpScale(result, thresholds, options.sex);
    }
    if (result && !result.isEstimate) return result;
    fallback ??= result;
  }
  return fallback;
}
