import type { PlannedSession, TrainingPlanDetail } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DraftResume, type DraftState, PlanPreview } from '../src/plan/PlanDraft';

// The "Create plan" page's draft (#695): the preview of a generated plan and the offer to continue with an earlier one.

const session = (overrides: Partial<PlannedSession>): PlannedSession => ({
  id: '00000000-0000-4000-8000-000000000001',
  planId: '00000000-0000-4000-8000-00000000000a',
  date: '2030-01-07',
  originalDate: null,
  sortOrder: 0,
  kind: 'endurance',
  sport: 'run',
  title: 'Easy run',
  notes: null,
  targets: { durationS: 2400, distanceM: null, zone: 2, workout: null },
  routineId: null,
  status: 'planned',
  completedActivityId: null,
  completedWorkoutId: null,
  completionSource: null,
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
  ...overrides,
});

const plan: TrainingPlanDetail = {
  id: '00000000-0000-4000-8000-00000000000a',
  name: 'Half Marathon Base',
  goal: 'First half marathon in April',
  focus: 'endurance',
  status: 'draft',
  source: 'ai',
  startDate: '2030-01-07',
  endDate: '2030-01-20',
  aiPrompt: 'plan-generation@1',
  aiModel: 'fixture-model',
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
  sessions: [
    session({}),
    session({ id: '00000000-0000-4000-8000-000000000002', date: '2030-01-15', title: 'Long run' }),
  ],
};

const noop = () => undefined;
const preview = (state: DraftState) =>
  renderToStaticMarkup(createElement(PlanPreview, { plan, state, onKeep: noop, onDiscard: noop, onRetry: noop }));
const resume = (state: DraftState) =>
  renderToStaticMarkup(createElement(DraftResume, { plan, state, onContinue: noop, onDiscard: noop }));

describe('PlanPreview', () => {
  it('shows the draft by week and says it is not in the calendar yet', () => {
    const html = preview('idle');
    expect(html).toContain('Half Marathon Base');
    expect(html).toContain('First half marathon in April');
    expect(html).toContain('This plan isn’t in your calendar until you keep it.');
    expect(html).toContain('Week 1');
    expect(html).toContain('Week 2');
    expect(html).toContain('Easy run');
    expect(html).toContain('Long run');
    expect(html).toContain('Keep plan');
    expect(html).not.toContain('disabled=""');
  });

  it('disables the actions while keeping, and says when keeping failed', () => {
    const keeping = preview('keeping');
    expect(keeping).toContain('Saving the plan…');
    expect(keeping.match(/disabled=""/g)).toHaveLength(3);
    const failed = preview('keep_failed');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('Couldn’t keep the plan. Please try again.');
    expect(failed).not.toContain('disabled=""');
  });
});

describe('DraftResume', () => {
  it('offers to continue with the earlier draft or to discard it', () => {
    const html = resume('idle');
    expect(html).toContain('A plan you haven’t kept yet');
    expect(html).toContain('“Half Marathon Base” from your last visit isn’t in your calendar yet.');
    expect(html).toContain('Continue');
    expect(html).toContain('Discard');
    expect(html).not.toContain('disabled=""');
  });

  it('disables both while discarding, and says when discarding failed', () => {
    expect(resume('discarding').match(/disabled=""/g)).toHaveLength(2);
    expect(resume('discard_failed')).toContain('Couldn’t discard the plan. Please try again.');
  });
});
