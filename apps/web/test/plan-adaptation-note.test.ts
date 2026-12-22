import type { PlanAdaptation } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AdaptationNote } from '../src/plan/AdaptationNote';

// The weekly adaptation note on the plan calendar (task 4.5): why the week was eased and what changed.

const targets = (durationS: number, zone: number | null) => ({ durationS, distanceM: null, zone, workout: null });
const adaptation = (overrides: Partial<PlanAdaptation> = {}): PlanAdaptation => ({
  id: '00000000-0000-4000-8000-000000000001',
  planId: '00000000-0000-4000-8000-000000000002',
  weekStart: '2030-01-07',
  status: 'applied',
  trigger: 'scheduled',
  reasons: ['missed_week'],
  volumePercent: 60,
  maxZone: 2,
  summary: null,
  changes: [
    {
      sessionId: '00000000-0000-4000-8000-000000000003',
      date: '2030-01-08',
      title: 'Intervals',
      before: targets(3600, 4),
      after: targets(2160, 2),
    },
  ],
  prompt: null,
  model: null,
  requestedAt: '2030-01-07T05:00:00.000Z',
  completedAt: '2030-01-07T05:00:01.000Z',
  ...overrides,
});
const render = (a: PlanAdaptation) => renderToStaticMarkup(createElement(AdaptationNote, { adaptation: a }));

describe('AdaptationNote', () => {
  it('explains a rule-based adaptation by its reasons and lists the changes', () => {
    const html = render(adaptation());
    expect(html).toContain('This week was eased');
    expect(html).toContain('Most of last week was missed, so this week eases back in.');
    expect(html).toContain('Volume 60 % of plan · at most zone 2');
    expect(html).toContain('Tue Intervals: 60 min · Z4 → 36 min · Z2');
  });

  it('shows the model’s explanation instead of the reasons, and no cap without one', () => {
    const html = render(
      adaptation({
        reasons: ['low_completion'],
        maxZone: null,
        volumePercent: 80,
        summary: 'Take it easy.',
        changes: [],
      }),
    );
    expect(html).toContain('Take it easy.');
    expect(html).not.toContain('Part of last week');
    expect(html).toContain('Volume 80 % of plan');
    expect(html).not.toContain('What changed');
  });
});
