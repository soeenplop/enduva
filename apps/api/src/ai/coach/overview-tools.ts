// The coach's overview (#629, ADR-0011): the overall analysis's context, the blocks every user question about their own
// state starts from. Its nutrition, active-energy and medication blocks and the weight goal need `ai_nutrition`.
import * as z from 'zod';

import type { BodyContext } from '../context/body.js';
import { loadOverallContext } from '../overall/analysis.js';
import { OVERALL_LEGEND, overallInput, type OverallContext } from '../prompts/overall-analysis.js';
import { type CoachTool, defineTool } from './tool.js';

/**
 * The context as a turn without the AI nutrition consent may see it. The builders check the consent themselves; this
 * covers one granted while the turn runs, whose messages aren't marked as nutrition ones.
 */
function withoutNutrition({ body, ...context }: OverallContext): OverallContext {
  const { goal: _goal, ...measured }: BodyContext = body ?? {};
  return {
    ...context,
    nutrition: undefined,
    activeEnergy: undefined,
    medication: undefined,
    body: Object.keys(measured).length === 0 ? undefined : measured,
  };
}

const getOverview = defineTool({
  name: 'get_overview',
  description:
    'The user’s current state in aggregates: fitness, fatigue and form (CTL/ATL/TSB), load balance, VO2max and thresholds, endurance volume per sport, strength volume per muscle group and 1RM trend, weekly volume, personal records, body weight and body fat trend, and if available the weight goal, the nutrition of the last 14 days, active energy and medication periods. The result explains its blocks and units in `legend`.',
  input: z.object({}),
  run: async (ctx) => {
    const context = await loadOverallContext(ctx.tx, { day: ctx.today, at: new Date().toISOString() });
    const input = overallInput(ctx.nutrition ? context : withoutNutrition(context));
    return {
      legend: OVERALL_LEGEND,
      ...input.context,
      truncated: input.dropped.length > 0,
      ...(input.dropped.length === 0 ? {} : { blocksLeftOut: input.dropped }),
    };
  },
});

export const OVERVIEW_TOOLS: readonly CoachTool[] = [getOverview];
