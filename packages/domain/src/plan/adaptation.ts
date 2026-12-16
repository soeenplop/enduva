// Weekly plan adaptation (task 4.5, ADR-0009 → Adaptation): whether and how much the upcoming week of an active plan is
// eased, from the past week's completed vs. planned sessions, their RPE and the training load (CTL/ATL/TSB on the
// user's load model, TRIMP^exp or TSS). Pure: the API loads the inputs, applies the bounds (`adaptSessions`) or lets the model rewrite
// the sessions within them (`withinAdaptationBounds`), and stores what changed. Adaptation only ever eases a week: it
// never adds volume or intensity. A load series marked low-confidence (`lowConfidence`) is context only, never a trigger.

import { LOAD_MODEL_SCALE } from '../load/form.js';
import type { LoadModel } from '../load/trimp.js';

/** Below this share of the planned training time done, the past week counts as missed: an easy re-entry week. */
export const ADAPT_MISSED_SHARE = 0.25;
/** Below this share done (and not missed), the upcoming volume is reduced. */
export const ADAPT_LOW_COMPLETION_SHARE = 0.6;
/** An average session RPE at or above this, over at least `ADAPT_MIN_RPE_RATINGS` ratings, counts as high. */
export const ADAPT_HIGH_RPE = 8;
export const ADAPT_MIN_RPE_RATINGS = 2;
/** Form (TSB) below minus the larger of these two counts as high fatigue: an absolute floor (TSS scale, times the
 * model's `LOAD_MODEL_SCALE`: 35 for TRIMP^exp)… */
export const ADAPT_FATIGUE_TSB = 20;
/** …and a share of fitness (CTL), so a fit athlete's normal training block doesn't trigger it. */
export const ADAPT_FATIGUE_TSB_SHARE_OF_CTL = 0.4;
/** A load series is low-confidence when more than this share of its load is estimated or of its sessions unscored. */
export const ADAPT_MAX_UNCERTAIN_SHARE = 0.5;
/** The upcoming week never drops below this share of its planned volume. */
export const ADAPT_MIN_VOLUME_FACTOR = 0.5;
/** How far the model's rewrite may exceed the volume bound, in seconds (rounding to whole minutes). */
export const ADAPT_BOUND_TOLERANCE_S = 5 * 60;

export const adaptationReasons = ['missed_week', 'low_completion', 'high_rpe', 'high_fatigue'] as const;
export type AdaptationReason = (typeof adaptationReasons)[number];

/** What each reason does on its own; several combine to the smallest factor and the lowest zone cap. */
const EFFECTS: Readonly<Record<AdaptationReason, { readonly volumeFactor: number; readonly maxZone: number | null }>> =
  {
    missed_week: { volumeFactor: 0.6, maxZone: 2 },
    low_completion: { volumeFactor: 0.8, maxZone: null },
    high_rpe: { volumeFactor: 0.85, maxZone: 3 },
    high_fatigue: { volumeFactor: 0.8, maxZone: 3 },
  };

/** The training-load series at the start of the upcoming week. */
export interface AdaptationLoad {
  /** Fitness (42-day average load). */
  readonly ctl: number;
  /** Fatigue (7-day average load). */
  readonly atl: number;
  /** Form: CTL − ATL. */
  readonly tsb: number;
  /** Share of the window's load that is estimated (estimated thresholds or summary data), 0–1. */
  readonly estimatedShare: number;
  /** Share of the window's sessions without a load (no method applies, e.g. no thresholds), 0–1. */
  readonly unscoredShare: number;
  /** The scale CTL, ATL and TSB are on; `tss` when not given. */
  readonly model?: LoadModel | undefined;
}

export interface AdaptationInput {
  /** The past week's planned training time (training sessions, not rest), in seconds. */
  readonly plannedS: number;
  /** The planned time of the past week's sessions that were done, in seconds. */
  readonly completedS: number;
  /** The session RPEs (1–10) of the past week's activities and workouts. */
  readonly rpe: readonly number[];
  /** The load series, if the user has one. */
  readonly load?: AdaptationLoad | undefined;
}

export interface AdaptationDecision {
  /** Why the week is eased; empty when it stays as planned. */
  readonly reasons: readonly AdaptationReason[];
  /** The share of the planned volume the upcoming week keeps (1 when unchanged). */
  readonly volumeFactor: number;
  /** The highest heart-rate zone a session may target, or null for no cap. */
  readonly maxZone: number | null;
  /** The load series was low-confidence: given as context, never a trigger. */
  readonly loadLowConfidence: boolean;
  /** Rounded inputs, for the explanation. */
  readonly completionShare: number | null;
  readonly averageRpe: number | null;
}

/** Whether a load series is too uncertain to trigger an adaptation. */
export function isLowConfidence(load: AdaptationLoad): boolean {
  return (
    load.ctl <= 0 || load.estimatedShare > ADAPT_MAX_UNCERTAIN_SHARE || load.unscoredShare > ADAPT_MAX_UNCERTAIN_SHARE
  );
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** The adaptation the past week calls for. */
export function adaptationDecision(input: AdaptationInput): AdaptationDecision {
  const reasons: AdaptationReason[] = [];
  const completionShare = input.plannedS > 0 ? Math.min(1, input.completedS / input.plannedS) : null;
  if (completionShare !== null) {
    if (completionShare < ADAPT_MISSED_SHARE) reasons.push('missed_week');
    else if (completionShare < ADAPT_LOW_COMPLETION_SHARE) reasons.push('low_completion');
  }
  const ratings = input.rpe.filter((r) => Number.isFinite(r) && r >= 1 && r <= 10);
  const averageRpe = ratings.length === 0 ? null : ratings.reduce((a, b) => a + b, 0) / ratings.length;
  if (averageRpe !== null && ratings.length >= ADAPT_MIN_RPE_RATINGS && averageRpe >= ADAPT_HIGH_RPE)
    reasons.push('high_rpe');
  const loadLowConfidence = input.load !== undefined && isLowConfidence(input.load);
  if (input.load !== undefined && !loadLowConfidence) {
    const { tsb, ctl, model = 'tss' } = input.load;
    const floor = ADAPT_FATIGUE_TSB * LOAD_MODEL_SCALE[model];
    if (tsb < -Math.max(floor, ADAPT_FATIGUE_TSB_SHARE_OF_CTL * ctl)) reasons.push('high_fatigue');
  }
  let volumeFactor = 1;
  let maxZone: number | null = null;
  for (const reason of reasons) {
    const effect = EFFECTS[reason];
    volumeFactor = Math.min(volumeFactor, effect.volumeFactor);
    if (effect.maxZone !== null) maxZone = maxZone === null ? effect.maxZone : Math.min(maxZone, effect.maxZone);
  }
  return {
    reasons,
    volumeFactor: Math.max(ADAPT_MIN_VOLUME_FACTOR, volumeFactor),
    maxZone,
    loadLowConfidence,
    completionShare: completionShare === null ? null : round(completionShare, 2),
    averageRpe: averageRpe === null ? null : round(averageRpe, 1),
  };
}

// Sessions ----------------------------------------------------------------------------------------------------------

/** A step target as adaptation sees it: only heart-rate zones are capped. */
interface StepTarget {
  readonly metric: string;
  readonly zone: number | null;
}
interface Step {
  readonly target: StepTarget | null;
}
interface Workout<S extends Step = Step> {
  readonly warmup: S | null;
  readonly blocks: readonly { readonly iterations: number; readonly steps: readonly S[] }[];
  readonly cooldown: S | null;
}

/** A session's targets as adaptation sees them. */
export interface AdaptableTargets {
  readonly durationS: number | null;
  readonly distanceM: number | null;
  readonly zone: number | null;
  readonly workout: Workout | null;
}

/** An upcoming training session that adaptation may change. */
export interface AdaptableSession<T extends AdaptableTargets = AdaptableTargets> {
  readonly kind: string;
  readonly targets: T;
}

const capZone = (zone: number | null, maxZone: number | null) =>
  zone === null || maxZone === null ? zone : Math.min(zone, maxZone);

function capStep<S extends Step>(step: S, maxZone: number | null): S {
  if (step.target === null || step.target.metric !== 'heart_rate_zone') return step;
  return { ...step, target: { ...step.target, zone: capZone(step.target.zone, maxZone) } };
}

/** A structured workout eased: fewer repeats of each block (at least one) and work zones capped. */
function adaptWorkout<W extends Workout>(workout: W, factor: number, maxZone: number | null): W {
  return {
    ...workout,
    warmup: workout.warmup === null ? null : capStep(workout.warmup, maxZone),
    blocks: workout.blocks.map((block) => ({
      ...block,
      iterations: Math.max(1, Math.round(block.iterations * factor)),
      steps: block.steps.map((step) => capStep(step, maxZone)),
    })),
    cooldown: workout.cooldown === null ? null : capStep(workout.cooldown, maxZone),
  };
}

/** Rounds seconds to whole minutes, at least one. */
const minutes = (seconds: number) => Math.max(60, Math.round(seconds / 60) * 60);
/** Rounds metres to whole 100 m, at least one metre. */
const hundredMetres = (metres: number) => Math.max(1, Math.round(metres / 100) * 100);

/** One session's targets eased by the decision (the deterministic adaptation). */
export function adaptTargets<T extends AdaptableTargets>(targets: T, decision: AdaptationDecision): T {
  const factor = decision.volumeFactor;
  return {
    ...targets,
    durationS: targets.durationS === null ? null : Math.min(targets.durationS, minutes(targets.durationS * factor)),
    distanceM:
      targets.distanceM === null ? null : Math.min(targets.distanceM, hundredMetres(targets.distanceM * factor)),
    zone: capZone(targets.zone, decision.maxZone),
    workout: targets.workout === null ? null : adaptWorkout(targets.workout, factor, decision.maxZone),
  };
}

/** The upcoming sessions eased by the decision; rest sessions and an unchanged decision leave them as they are. */
export function adaptSessions<T extends AdaptableTargets, S extends AdaptableSession<T>>(
  sessions: readonly S[],
  decision: AdaptationDecision,
): S[] {
  if (decision.reasons.length === 0) return [...sessions];
  return sessions.map((s) => (s.kind === 'rest' ? s : { ...s, targets: adaptTargets(s.targets, decision) }));
}

/**
 * Whether `adapted` (the same sessions, in order, e.g. as the model rewrote them) stays within the decision's bounds:
 * no session longer or farther than before, no zone above the cap (or above the session's own), and the week's
 * training time at most the volume factor of the planned time (plus `ADAPT_BOUND_TOLERANCE_S`). A target the plan
 * doesn't set stays unset, and every target set is a valid one: a positive duration and distance, a zone of 1–5.
 */
export function withinAdaptationBounds(
  original: readonly AdaptableSession[],
  adapted: readonly AdaptableSession[],
  decision: AdaptationDecision,
): boolean {
  if (original.length !== adapted.length) return false;
  let plannedS = 0;
  let adaptedS = 0;
  for (const [i, before] of original.entries()) {
    const after = adapted[i]!;
    if (after.kind !== before.kind) return false;
    if (before.kind === 'rest') continue;
    const was = before.targets;
    const is = after.targets;
    if (was.durationS !== null && (is.durationS === null || is.durationS > was.durationS)) return false;
    if (was.durationS === null && is.durationS !== null) return false;
    if (is.durationS !== null && !(is.durationS > 0)) return false;
    if (was.distanceM !== null && is.distanceM !== null && is.distanceM > was.distanceM) return false;
    if (was.distanceM === null && is.distanceM !== null) return false;
    if (is.distanceM !== null && !(is.distanceM > 0)) return false;
    if (is.zone !== null && (!Number.isInteger(is.zone) || is.zone < 1 || is.zone > 5)) return false;
    if (
      is.zone !== null &&
      ((was.zone !== null && is.zone > was.zone) || capZone(is.zone, decision.maxZone) !== is.zone)
    )
      return false;
    if (was.zone === null && is.zone !== null) return false;
    plannedS += was.durationS ?? 0;
    adaptedS += is.durationS ?? 0;
  }
  return adaptedS <= plannedS * decision.volumeFactor + ADAPT_BOUND_TOLERANCE_S;
}
