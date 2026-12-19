// The overall analysis prompt (#520): the input's fixed block order, its size budget with the drop order, and the
// rendered request, and what a version stores about its input.
import { describe, expect, it } from 'vitest';

import { ContextTooLarge } from '../src/ai/context/budget.js';
import { inputSummary } from '../src/ai/overall/analysis.js';
import {
  OVERALL_BLOCKS,
  OVERALL_DROP_ORDER,
  type OverallContext,
  overallAnalysisPrompt,
  overallInput,
} from '../src/ai/prompts/overall-analysis.js';

describe('overall input', () => {
  const blocks: OverallContext = {
    personalRecords: { run: [{ distanceM: 5000, seconds: 1300, daysAgo: 20 }] },
    body: { latestWeight: { kg: 80, daysAgo: 1 } },
    trainingLoad: { load: [{ daysBefore: 0, ctl: 40, atl: 50, tsb: -10 }] },
    medication: undefined,
    nutrition: { days: [] },
  };

  it('keeps the fixed block order and leaves missing blocks out', () => {
    const input = overallInput(blocks);
    expect(Object.keys(input.context)).toEqual(['trainingLoad', 'nutrition', 'body', 'personalRecords']);
    expect(input.blocks).toEqual(['trainingLoad', 'nutrition', 'body', 'personalRecords']);
    expect(input.dropped).toEqual([]);
  });

  it('drops blocks in the drop order until it fits', () => {
    const size = (context: OverallContext) => JSON.stringify(context).length;
    const withoutRecords = size({ ...blocks, personalRecords: undefined });
    const input = overallInput(blocks, withoutRecords);
    expect(input.dropped).toEqual(['personalRecords']);
    expect(overallInput(blocks, 2).blocks).toEqual([]);
    expect(overallInput(blocks, 2).dropped).toEqual(['trainingLoad', 'nutrition', 'body', 'personalRecords']);
    expect(() => overallInput(blocks, 1)).toThrow(ContextTooLarge);
  });

  it('can drop every block, each once', () => {
    expect(new Set(OVERALL_DROP_ORDER)).toEqual(new Set(OVERALL_BLOCKS));
    expect(OVERALL_DROP_ORDER).toHaveLength(OVERALL_BLOCKS.length);
  });

  it('renders the same request for the same data, in either language, with the medical-advice rule', () => {
    const input = overallInput(blocks);
    const en = overallAnalysisPrompt.render(input, 'en');
    expect(overallAnalysisPrompt.render(overallInput({ ...blocks }), 'en')).toEqual(en);
    expect(en.prompt.endsWith(JSON.stringify(input.context))).toBe(true);
    expect(en.system).toContain('no medical advice');
    expect(en.system).toContain('nextDayForm');
    expect(overallAnalysisPrompt.render(input, 'de').system).toContain('Tagesbeginn');
    expect(overallAnalysisPrompt.render(input, 'de').system).toContain('keine medizinischen Ratschläge');
  });

  it('summarises the window and blocks without data', () => {
    expect(inputSummary({ day: '2026-12-09', at: '2026-12-09T07:00:00Z' }, overallInput(blocks, 2))).toEqual({
      from: '2026-10-15',
      to: '2026-12-09',
      blocks: [],
      dropped: ['trainingLoad', 'nutrition', 'body', 'personalRecords'],
    });
  });
});
