import type { LoadModel } from './trimp.js';

// Form (TSB) bands per load model (ADR-0006 → Load models). The bands were set on the TSS scale; TRIMP^exp values are
// larger by `LOAD_MODEL_SCALE.trimp`, so every absolute load threshold (form bands, the plan adaptation's fatigue
// floor) is multiplied by it. Thresholds relative to CTL need no scaling.

/**
 * How much larger a load is on each model than on the TSS scale. One hour at threshold is 100 TSS and, with the
 * default heart-rate reserve at threshold (0.85), about 167 (male), 176 (unknown) or 181 (female) TRIMP^exp; easy
 * sessions sit near 1.5 times their TSS. 1.75 is the round middle.
 */
export const LOAD_MODEL_SCALE: Readonly<Record<LoadModel, number>> = { tss: 1, trimp: 1.75 };

/** How the form reads: fresh above `fresh`, fatigued below `fatigued`, balanced in between. */
export type FormState = 'fresh' | 'balanced' | 'fatigued';

export interface FormBands {
  /** TSB above this is fresh. */
  readonly fresh: number;
  /** TSB below this is fatigued. */
  readonly fatigued: number;
}

/** The bands on the TSS scale: fresh above +5, fatigued below −10. */
export const TSS_FORM_BANDS: FormBands = { fresh: 5, fatigued: -10 };

/** The bands of a model: the TSS bands times its scale (TRIMP^exp: fresh above +8.75, fatigued below −17.5). */
export function formBands(model: LoadModel): FormBands {
  const scale = LOAD_MODEL_SCALE[model];
  return { fresh: TSS_FORM_BANDS.fresh * scale, fatigued: TSS_FORM_BANDS.fatigued * scale };
}

export function formState(tsb: number, bands: FormBands): FormState {
  if (tsb > bands.fresh) return 'fresh';
  if (tsb < bands.fatigued) return 'fatigued';
  return 'balanced';
}
