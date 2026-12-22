import { describe, expect, it } from 'vitest';

import {
  adaptationDecision,
  type AdaptationInput,
  type AdaptableSession,
  adaptSessions,
  isLowConfidence,
  withinAdaptationBounds,
} from '../src/index.js';

// Fixture scenarios (task 4.5 acceptance): a week as planned, a missed week, a week at high RPE, a fatigued athlete,
// and the same fatigue on a low-confidence series.
const H = 3600;
const LOAD = { ctl: 50, atl: 55, tsb: -5, estimatedShare: 0.1, unscoredShare: 0 };
const ON_PLAN: AdaptationInput = { plannedS: 5 * H, completedS: 5 * H, rpe: [5, 6, 6], load: LOAD };
const MISSED_WEEK: AdaptationInput = { plannedS: 5 * H, completedS: 0, rpe: [], load: { ...LOAD, tsb: 12 } };
const HIGH_RPE: AdaptationInput = { plannedS: 5 * H, completedS: 5 * H, rpe: [8, 9, 8], load: LOAD };
const FATIGUED: AdaptationInput = { ...ON_PLAN, load: { ...LOAD, atl: 85, tsb: -35 } };
const FATIGUED_ESTIMATED: AdaptationInput = { ...ON_PLAN, load: { ...FATIGUED.load!, estimatedShare: 0.8 } };
const FATIGUED_UNSCORED: AdaptationInput = { ...ON_PLAN, load: { ...FATIGUED.load!, unscoredShare: 0.7 } };

const targets = (durationS: number | null, zone: number | null = null, distanceM: number | null = null) => ({
  durationS,
  distanceM,
  zone,
  workout: null,
});
const WEEK: AdaptableSession[] = [
  { kind: 'endurance', targets: targets(45 * 60, 2, 8000) },
  { kind: 'rest', targets: targets(null) },
  {
    kind: 'endurance',
    targets: {
      durationS: 60 * 60,
      distanceM: null,
      zone: 4,
      workout: {
        warmup: { target: { metric: 'heart_rate_zone', zone: 2 } },
        blocks: [
          {
            iterations: 6,
            steps: [
              { target: { metric: 'heart_rate_zone', zone: 5 } },
              { target: { metric: 'heart_rate_zone', zone: 1 } },
            ],
          },
        ],
        cooldown: null,
      },
    },
  },
  { kind: 'strength', targets: targets(50 * 60) },
  { kind: 'endurance', targets: targets(120 * 60, 2, 20000) },
];

describe('adaptationDecision', () => {
  it('leaves a week on plan as it is', () => {
    const decision = adaptationDecision(ON_PLAN);
    expect(decision).toMatchObject({ reasons: [], volumeFactor: 1, maxZone: null, loadLowConfidence: false });
    expect(adaptSessions(WEEK, decision)).toEqual(WEEK);
  });

  it('eases back in after a missed week: less volume, easy zones only', () => {
    const decision = adaptationDecision(MISSED_WEEK);
    expect(decision).toMatchObject({ reasons: ['missed_week'], volumeFactor: 0.6, maxZone: 2, completionShare: 0 });
    const adapted = adaptSessions(WEEK, decision);
    expect(adapted.map((s) => s.targets.durationS)).toEqual([27 * 60, null, 36 * 60, 30 * 60, 72 * 60]);
    expect(adapted[0]!.targets.distanceM).toBe(4800);
    expect(adapted[2]!.targets.zone).toBe(2);
    const workout = adapted[2]!.targets.workout!;
    expect(workout.blocks[0]!.iterations).toBe(4);
    expect(workout.blocks[0]!.steps.map((s) => s.target?.zone)).toEqual([2, 1]);
    expect(withinAdaptationBounds(WEEK, adapted, decision)).toBe(true);
  });

  it('reduces volume after a partly done week, without capping intensity', () => {
    const decision = adaptationDecision({ ...ON_PLAN, completedS: 2.5 * H });
    expect(decision).toMatchObject({ reasons: ['low_completion'], volumeFactor: 0.8, maxZone: null });
  });

  it('lowers intensity and volume after a week at high RPE', () => {
    const decision = adaptationDecision(HIGH_RPE);
    expect(decision).toMatchObject({ reasons: ['high_rpe'], volumeFactor: 0.85, maxZone: 3, averageRpe: 8.3 });
    const adapted = adaptSessions(WEEK, decision);
    expect(adapted[2]!.targets.zone).toBe(3);
    expect(adapted[0]!.targets.zone).toBe(2);
    expect(withinAdaptationBounds(WEEK, adapted, decision)).toBe(true);
  });

  it('never lengthens a short distance by rounding', () => {
    const short: AdaptableSession[] = [{ kind: 'endurance', targets: targets(10 * 60, 2, 180) }];
    const decision = adaptationDecision(HIGH_RPE);
    const adapted = adaptSessions(short, decision);
    expect(adapted[0]!.targets.distanceM).toBe(180);
    expect(withinAdaptationBounds(short, adapted, decision)).toBe(true);
  });

  it('needs at least two ratings for high RPE', () => {
    expect(adaptationDecision({ ...ON_PLAN, rpe: [10] }).reasons).toEqual([]);
  });

  it('eases a fatigued athlete (TSB far below zero)', () => {
    expect(adaptationDecision(FATIGUED)).toMatchObject({ reasons: ['high_fatigue'], volumeFactor: 0.8, maxZone: 3 });
  });

  it('scales the fatigue threshold with fitness', () => {
    const fit = { ...LOAD, ctl: 100, atl: 130, tsb: -30 };
    expect(adaptationDecision({ ...ON_PLAN, load: fit }).reasons).toEqual([]);
  });

  it.each([
    ['mostly estimated', FATIGUED_ESTIMATED],
    ['mostly unscored', FATIGUED_UNSCORED],
  ])('never triggers on a low-confidence series (%s), only notes it', (_name, input) => {
    expect(adaptationDecision(input)).toMatchObject({ reasons: [], volumeFactor: 1, loadLowConfidence: true });
  });

  it('still reacts to RPE when the series is low-confidence', () => {
    const decision = adaptationDecision({ ...HIGH_RPE, load: FATIGUED_ESTIMATED.load });
    expect(decision).toMatchObject({ reasons: ['high_rpe'], loadLowConfidence: true });
  });

  it('combines reasons to the strongest easing', () => {
    const decision = adaptationDecision({ ...FATIGUED, completedS: 0, rpe: [9, 9] });
    expect(decision).toMatchObject({
      reasons: ['missed_week', 'high_rpe', 'high_fatigue'],
      volumeFactor: 0.6,
      maxZone: 2,
    });
  });

  it('has no completion trigger without planned training', () => {
    expect(adaptationDecision({ plannedS: 0, completedS: 0, rpe: [] })).toMatchObject({
      reasons: [],
      completionShare: null,
    });
  });
});

describe('isLowConfidence', () => {
  it('flags an empty series', () => expect(isLowConfidence({ ...LOAD, ctl: 0 })).toBe(true));
  it('accepts a measured series', () => expect(isLowConfidence(LOAD)).toBe(false));
});

describe('withinAdaptationBounds', () => {
  const decision = adaptationDecision(HIGH_RPE);
  const with_ = (i: number, t: Partial<AdaptableSession['targets']>) =>
    adaptSessions(WEEK, decision).map((s, j) => (j === i ? { ...s, targets: { ...s.targets, ...t } } : s));

  it('accepts a rewrite that moves the cut between sessions', () => {
    // Keep the long run, cut the intervals harder.
    const rewrite = with_(4, { durationS: 120 * 60 }).map((s, j) =>
      j === 2 ? { ...s, targets: { ...s.targets, durationS: 30 * 60 } } : s,
    );
    expect(withinAdaptationBounds(WEEK, rewrite, decision)).toBe(true);
  });

  it.each([
    ['a longer session', with_(0, { durationS: 50 * 60 })],
    ['a zone above the cap', with_(2, { zone: 4 })],
    ['a zone above the session’s own', with_(0, { zone: 3 })],
    ['a farther session', with_(0, { distanceM: 9000 })],
    ['a zero duration', with_(0, { durationS: 0 })],
    ['a negative duration', with_(0, { durationS: -60 })],
    ['a zero distance', with_(0, { distanceM: 0 })],
    ['a negative distance', with_(0, { distanceM: -500 })],
    ['zone 0', with_(0, { zone: 0 })],
    ['a fractional zone', with_(0, { zone: 1.5 })],
    ['a week over the volume bound', adaptSessions(WEEK, { ...decision, volumeFactor: 1 })],
    ['a missing session', WEEK.slice(1)],
  ])('refuses %s', (_name, rewrite) => {
    expect(withinAdaptationBounds(WEEK, rewrite, decision)).toBe(false);
  });

  it('refuses targets the plan doesn’t set', () => {
    const open: AdaptableSession[] = [{ kind: 'endurance', targets: targets(null, null, null) }];
    const add = (t: Partial<AdaptableSession['targets']>) => [{ ...open[0]!, targets: { ...open[0]!.targets, ...t } }];
    expect(withinAdaptationBounds(open, open, decision)).toBe(true);
    expect(withinAdaptationBounds(open, add({ durationS: 30 * 60 }), decision)).toBe(false);
    expect(withinAdaptationBounds(open, add({ distanceM: 5000 }), decision)).toBe(false);
    expect(withinAdaptationBounds(open, add({ zone: 2 }), decision)).toBe(false);
  });
});
