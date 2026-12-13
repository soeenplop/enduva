// AI plan generation (task 4.2) against recorded fixtures: the rendered request matches its recording, a valid answer
// becomes a plan that passes validation, an answer that breaks a rule is generated once more, and two invalid answers
// are refused. The conversion refuses plans that aren't of the requested shape.
import { PlannedSessionData } from '@enduva/contracts';
import type { Database } from '@enduva/db';
import { planViolations } from '@enduva/domain';
import { describe, expect, it, vi } from 'vitest';

import { planGenerationPrompt } from '../src/ai/prompts/plan-generation.js';
import { AiOutputInvalid, runPrompt } from '../src/ai/run.js';
import { planDraft, planGenerationInput, validPlanDraft } from '../src/ai/training/plan-generation.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';
import { answer, CHOICES } from './plan-generation-fixtures.js';

vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));

const USER = '00000000-0000-4000-8000-000000000001';

async function generate(name: string, locale: 'en' | 'de' = 'en') {
  const model = replay(loadRecording(`plan-generation-${name}`, planGenerationPrompt));
  const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, planGenerationPrompt, {
    userId: USER,
    input: planGenerationInput(CHOICES),
    locale,
    accept: (output) => validPlanDraft(output, CHOICES) !== undefined,
  });
  if (outcome.status !== 'done') throw new Error(outcome.status);
  return { outcome, calls: model.doGenerateCalls.length, draft: validPlanDraft(outcome.output, CHOICES) };
}

describe('plan generation', () => {
  it.each(['en', 'de'] as const)('turns a valid %s answer into a plan that passes validation', async (locale) => {
    const { outcome, calls, draft } = await generate(locale, locale);
    expect(calls).toBe(1);
    expect(outcome.prompt).toBe('plan-generation@1');
    expect(draft!.name).toBe(locale === 'en' ? 'Half Marathon Base' : 'Halbmarathon-Grundlage');
    expect(draft!.endDate).toBe('2027-01-31');
    // 4 weeks × (5 training sessions + 3 rest days).
    expect(draft!.sessions).toHaveLength(32);
    for (const session of draft!.sessions) expect(PlannedSessionData.parse(session)).toEqual(session);
    expect(
      planViolations({
        startDate: CHOICES.startDate,
        endDate: draft!.endDate,
        sessions: draft!.sessions.map((s) => ({ date: s.date, kind: s.kind, durationS: s.targets.durationS })),
        maxTrainingDaysPerWeek: CHOICES.daysPerWeek,
        weeklyBudgetS: CHOICES.hoursPerWeek * 3600,
      }),
    ).toEqual([]);
    expect(draft!.sessions.slice(0, 3)).toEqual([
      {
        date: '2027-01-04',
        sortOrder: 0,
        kind: 'endurance',
        sport: 'run',
        title: locale === 'en' ? 'Easy run' : 'Lockerer Lauf',
        notes: locale === 'en' ? 'Keep it conversational.' : 'Im Plauderton laufen.',
        targets: { durationS: 2400, distanceM: 7000, zone: 2, workout: null },
        routineId: null,
      },
      {
        date: '2027-01-04',
        sortOrder: 1,
        kind: 'strength',
        sport: null,
        title: locale === 'en' ? 'Full-body strength' : 'Ganzkörperkraft',
        notes: null,
        targets: { durationS: 2700, distanceM: null, zone: null, workout: null },
        routineId: null,
      },
      {
        date: '2027-01-05',
        sortOrder: 0,
        kind: 'rest',
        sport: null,
        title: null,
        notes: null,
        targets: { durationS: null, distanceM: null, zone: null, workout: null },
        routineId: null,
      },
    ]);
  });

  it('generates once more when the first plan breaks a rule', async () => {
    const { calls, draft } = await generate('invalid-once');
    expect(calls).toBe(2);
    expect(draft).toBeDefined();
  });

  it('refuses two plans that break the progression rules', async () => {
    await expect(generate('invalid')).rejects.toThrow(AiOutputInvalid);
  });

  it('renders only the choices, the weekday and the rules', () => {
    const { prompt } = planGenerationPrompt.render(planGenerationInput(CHOICES), 'en');
    expect(prompt).toContain('"firstDay":"Monday"');
    expect(prompt).toContain('"maxWeeklyIncreasePercent":10');
    expect(prompt).not.toContain('2027');
    expect(prompt.endsWith(`Goal (the athlete's words): "First half marathon in April"`)).toBe(true);
  });
});

describe('planDraft', () => {
  const valid = answer('en');
  const withSession = (patch: object) => ({
    ...valid,
    weeks: [{ sessions: [{ ...valid.weeks[0]!.sessions[0]!, ...patch }] }, ...valid.weeks.slice(1)],
  });

  it('refuses another number of weeks, unknown days and sports, and strength in an endurance plan', () => {
    expect(planDraft({ ...valid, weeks: valid.weeks.slice(1) }, CHOICES)).toBeUndefined();
    expect(planDraft(withSession({ day: 8 }), CHOICES)).toBeUndefined();
    expect(planDraft(withSession({ day: 1.5 }), CHOICES)).toBeUndefined();
    expect(planDraft(withSession({ sport: 'ride' }), CHOICES)).toBeUndefined();
    expect(planDraft(withSession({ sport: null }), CHOICES)).toBeUndefined();
    expect(planDraft(withSession({ durationMin: 0 }), CHOICES)).toBeUndefined();
    expect(planDraft(valid, { ...CHOICES, focus: 'endurance' })).toBeUndefined();
    expect(planDraft(valid, { ...CHOICES, focus: 'strength', sports: [] })).toBeUndefined();
  });

  it('cleans names and notes, and drops an unknown zone and a non-positive distance', () => {
    const draft = planDraft(withSession({ title: ' \u0000 ', notes: 'Easy\nnow', zone: 9, distanceKm: 0 }), CHOICES)!;
    expect(draft.sessions[0]).toMatchObject({
      title: 'Endurance',
      notes: 'Easy now',
      targets: { durationS: 2400, distanceM: null, zone: null },
    });
  });

  it('turns a valid plan that breaks a rule into no draft', () => {
    expect(planDraft(answer('en', [1, 1.6, 1, 1]), CHOICES)).toBeDefined();
    expect(validPlanDraft(answer('en', [1, 1.6, 1, 1]), CHOICES)).toBeUndefined();
    expect(validPlanDraft(answer('en'), { ...CHOICES, daysPerWeek: 3 })).toBeUndefined();
  });
});
