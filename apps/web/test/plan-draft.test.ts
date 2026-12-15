import { PlanGenerationRequest } from '@enduva/contracts';
import { describe, expect, it } from 'vitest';
import { defaultChoices, draftWeeks, nextMonday, withFocus } from '../src/plan/draft';

describe('draftWeeks', () => {
  it('splits the plan into weeks of seven days with their sessions', () => {
    const sessions = [
      { id: 'a', date: '2030-01-07' },
      { id: 'b', date: '2030-01-07' },
      { id: 'c', date: '2030-01-15' },
    ];
    const weeks = draftWeeks({ startDate: '2030-01-07', endDate: '2030-01-20', sessions });
    expect(weeks.map((w) => w.number)).toEqual([1, 2]);
    expect(weeks.map((w) => w.days.length)).toEqual([7, 7]);
    expect(weeks[0]!.days[0]).toEqual({ date: '2030-01-07', sessions: [sessions[0], sessions[1]] });
    expect(weeks[1]!.days[1]).toEqual({ date: '2030-01-15', sessions: [sessions[2]] });
    expect(weeks[1]!.days[6]!.date).toBe('2030-01-20');
  });

  it('counts weeks from the start day, not from Monday', () => {
    const weeks = draftWeeks({ startDate: '2030-01-09', endDate: '2030-01-15', sessions: [] });
    expect(weeks).toHaveLength(1);
    expect(weeks[0]!.days.map((d) => d.date)).toEqual([
      '2030-01-09',
      '2030-01-10',
      '2030-01-11',
      '2030-01-12',
      '2030-01-13',
      '2030-01-14',
      '2030-01-15',
    ]);
  });
});

describe('form choices', () => {
  it('starts on the next Monday, or today on a Monday', () => {
    expect(nextMonday('2030-01-07')).toBe('2030-01-07');
    expect(nextMonday('2030-01-08')).toBe('2030-01-14');
    expect(nextMonday('2030-01-13')).toBe('2030-01-14');
  });

  it('defaults to choices the API accepts', () => {
    expect(PlanGenerationRequest.safeParse(defaultChoices('2030-01-08')).success).toBe(true);
  });

  it('keeps the sports valid when the focus changes', () => {
    const base = { ...defaultChoices('2030-01-08'), sports: ['ride', 'swim_pool'] as const };
    const strength = withFocus({ ...base, sports: [...base.sports] }, 'strength');
    expect(strength.sports).toEqual([]);
    expect(PlanGenerationRequest.safeParse(strength).success).toBe(true);
    const hybrid = withFocus(strength, 'hybrid');
    expect(hybrid.sports).toEqual(['run']);
    expect(PlanGenerationRequest.safeParse(hybrid).success).toBe(true);
    expect(withFocus({ ...base, sports: [...base.sports] }, 'hybrid').sports).toEqual(['ride', 'swim_pool']);
  });
});
