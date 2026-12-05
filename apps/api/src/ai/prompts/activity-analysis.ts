// The post-activity analysis (task 1.9): a short read of one session, "what went well, what to watch", in the user's
// language. Input is data-minimised (docs/privacy/ai-data-flows.md): the session's numbers only, no title, notes,
// route, time of day or account data.
import * as z from 'zod';

import { definePrompt } from './prompt.js';

/**
 * The sport variants sent to the model: the ones the iOS app and the file import set (HealthKit, FIT sub-sports). Any
 * other `subType` is a client-chosen slug that may be a personal label, so it is never sent.
 */
export const ANALYSIS_SUB_TYPES: ReadonlySet<string> = new Set([
  'indoor',
  'outdoor',
  'trail',
  'road',
  'track',
  'treadmill',
  'walking',
  'mountain',
  'gravel_cycling',
  'indoor_cycling',
  'virtual_activity',
  'cyclocross',
  'lap_swimming',
  'open_water',
]);

/** Most laps sent: enough to read pacing, bounded for long sessions. */
export const ANALYSIS_MAX_LAPS = 30;

export interface AnalysisLap {
  readonly durationS: number;
  readonly distanceM: number | null;
  readonly avgHeartRate: number | null;
  readonly avgSpeedMps: number | null;
}

export interface AnalysisInput {
  readonly sport: string;
  readonly subType: string | null;
  readonly durationS: number;
  readonly movingTimeS: number | null;
  readonly distanceM: number | null;
  readonly elevationGainM: number | null;
  readonly avgHeartRate: number | null;
  readonly maxHeartRate: number | null;
  readonly avgSpeedMps: number | null;
  readonly avgCadence: number | null;
  readonly energyKcal: number | null;
  readonly rpe: number | null;
  /** TSS-equivalent load and its method (ADR-0006), if computed. */
  readonly load: { readonly value: number; readonly method: string } | null;
  readonly laps: readonly AnalysisLap[];
}

const SYSTEM = {
  en: `You are an endurance coach. Write a short analysis of one training session from its data, in English:
what went well and what to watch next time. At most 4 sentences, plain text, no headings or lists. Base every
statement on the data; if data is missing, don't guess it. No medical advice or diagnoses.`,
  de: `Du bist Ausdauertrainer. Schreibe eine kurze Analyse einer Trainingseinheit anhand ihrer Daten, auf Deutsch:
was gut lief und worauf beim nächsten Mal zu achten ist. Höchstens 4 Sätze, Fließtext, keine Überschriften oder
Listen. Stütze jede Aussage auf die Daten; fehlen Daten, rate sie nicht. Keine medizinischen Ratschläge oder Diagnosen.`,
} as const;

export const activityAnalysisPrompt = definePrompt({
  id: 'activity-analysis',
  version: 1,
  feature: 'activity_analysis',
  output: z.object({ analysis: z.string().min(1).max(2000) }),
  render: (input: AnalysisInput, locale) => ({
    system: SYSTEM[locale],
    prompt: `Session data (SI units: seconds, metres, m/s, bpm):\n${JSON.stringify(input)}`,
  }),
});
