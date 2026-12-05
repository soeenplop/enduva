// The activity analysis prompt (task 1.9) against recorded fixtures: the rendered request of each language matches its
// recording, and the answer is validated and returned in that language.
import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { type AnalysisInput, activityAnalysisPrompt } from '../src/ai/prompts/activity-analysis.js';
import { runPrompt } from '../src/ai/run.js';
import { analysisInput, type StoredActivity } from '../src/ai/training/analysis.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';

const recorded = vi.hoisted(() => ({ usage: [] as unknown[] }));
vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async (query: unknown) => (recorded.usage.push(query), { rows: [] }) }),
}));

/** A 10 km run with two kilometre splits and its load. */
const ANALYSIS_INPUT: AnalysisInput = {
  sport: 'run',
  subType: 'trail',
  durationS: 3600,
  movingTimeS: 3450,
  distanceM: 10_000,
  elevationGainM: 120.5,
  avgHeartRate: 148,
  maxHeartRate: 171,
  avgSpeedMps: 2.9,
  avgCadence: 172,
  energyKcal: 690,
  rpe: 6,
  load: { value: 72.4, method: 'hr_tss' },
  laps: [
    { durationS: 345, distanceM: 1000, avgHeartRate: 140, avgSpeedMps: 2.9 },
    { durationS: 338, distanceM: 1000, avgHeartRate: 151, avgSpeedMps: 2.96 },
  ],
};

describe('activity analysis prompt', () => {
  it.each(['en', 'de'] as const)('answers in %s, validated, with the prompt version and usage', async (locale) => {
    const recording = loadRecording(`activity-analysis-${locale}`, activityAnalysisPrompt);
    const model = replay(recording);
    const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, activityAnalysisPrompt, {
      userId: '00000000-0000-4000-8000-000000000001',
      input: ANALYSIS_INPUT,
      locale,
    });
    expect(outcome).toEqual({
      status: 'done',
      output: JSON.parse(recording.responses[0]!.text),
      prompt: 'activity-analysis@1',
      modelId: recording.modelId,
      usage: { inputTokens: recording.responses[0]!.inputTokens, outputTokens: recording.responses[0]!.outputTokens },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(recorded.usage.length).toBeGreaterThan(0);
  });

  it('sends none of the free-text fields or the route', () => {
    const { prompt } = activityAnalysisPrompt.render(ANALYSIS_INPUT, 'en');
    for (const field of ['title', 'description', 'privateNotes', 'startedAt', 'timeZone', 'device', 'externalId'])
      expect(prompt).not.toContain(field);
  });

  describe('input from a stored activity', () => {
    const stored = (subType: string | null): StoredActivity => ({
      sport: 'run',
      sub_type: subType,
      duration_s: 3600,
      moving_time_s: 3450,
      distance_m: 10_000,
      elevation_gain_m: 120.5,
      avg_heart_rate: 148,
      max_heart_rate: 171,
      avg_speed_mps: 2.9,
      avg_cadence: 172,
      energy_kcal: 690,
      rpe: 6,
      load_value: 72.4,
      load_method: 'hr_tss',
      laps: [
        { kind: 'auto_km', durationS: 345, distanceM: 1000, avgHeartRate: 140, avgSpeedMps: 2.9 },
        { kind: 'auto_km', durationS: 338, distanceM: 1000, avgHeartRate: 151, avgSpeedMps: 2.96 },
        { kind: 'pool_length', durationS: 30, distanceM: 25, avgHeartRate: null, avgSpeedMps: null },
      ],
    });

    it('is the recorded input for a known sub-type, without pool lengths or lap details', () => {
      expect(analysisInput(stored('trail'))).toEqual(ANALYSIS_INPUT);
    });

    it.each(['anna_birthday_run', 'with_my_coach', 'kliniktest'])('leaves out the unknown sub-type %s', (subType) => {
      const input = analysisInput(stored(subType));
      expect(input.subType).toBeNull();
      expect(activityAnalysisPrompt.render(input, 'en').prompt).not.toContain(subType);
    });
  });
});
