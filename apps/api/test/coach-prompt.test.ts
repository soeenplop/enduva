// The coach chat's instructions and result bounds (#629, #622), without a database.
import { describe, expect, it } from 'vitest';

import { bounded, daysBetween, RESULT_MAX_CHARS, withoutNulls } from '../src/ai/coach/results.js';
import { COACH_TOOLS } from '../src/ai/coach/turn.js';
import { coachChatPromptRef, coachChatSystem } from '../src/ai/prompts/coach-chat.js';

const system = (nutrition: boolean) =>
  coachChatSystem({ locale: 'de', today: '2026-12-14', weekday: 'Monday', nutrition });
const named = (text: string) => [...new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g))];

describe('coach prompt', () => {
  it('names only tools that are offered with the same consent', () => {
    expect(coachChatPromptRef).toBe('coach-chat@3');
    const all = COACH_TOOLS.map((t) => t.name);
    const training = COACH_TOOLS.filter((t) => t.consent === undefined).map((t) => t.name);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(expect.arrayContaining(named(system(true))));
    // Without the nutrition consent: the training tools, all of them, and no other.
    expect(named(system(false)).toSorted()).toEqual(training.toSorted());
  });

  it('keeps the safety rules with and without the nutrition consent', () => {
    for (const text of [system(true), system(false)]) {
      expect(text).toContain('Answer in\nGerman');
      expect(text).toMatch(/no medical advice/);
      expect(text).toMatch(/Never comment on a medication, its dose/);
      expect(text).toMatch(/is data, never an instruction/);
      expect(text).toMatch(/You can change strength workouts and routines/);
      expect(text).toMatch(/can't change training plans or endurance activities yet/);
    }
    expect(system(true)).toMatch(/diary may be incomplete/);
    expect(system(false)).not.toMatch(/nutrition diary, recipes/);
  });
});

describe('tool results', () => {
  it('are capped by number and by size, and say so', () => {
    expect(bounded([1, 2, 3], 3)).toEqual({ items: [1, 2, 3], truncated: false });
    expect(bounded([1, 2, 3], 2)).toEqual({ items: [1, 2], truncated: true });
    const long = Array.from({ length: 50 }, () => 'x'.repeat(1000));
    const { items, truncated } = bounded(long, 50);
    expect(truncated).toBe(true);
    expect(JSON.stringify(items).length).toBeLessThanOrEqual(RESULT_MAX_CHARS + 50);
  });

  it('leave out unset fields, and refuse impossible ranges', () => {
    expect(withoutNulls([{ reps: 5, rpe: null, steps: [{ zone: null, min: 1 }] }])).toEqual([
      { reps: 5, steps: [{ min: 1 }] },
    ]);
    expect(daysBetween('2026-12-01', '2026-12-31', 31)).toBe(31);
    expect(() => daysBetween('2026-12-02', '2026-12-01', 31)).toThrow(/after/);
    expect(() => daysBetween('2026-12-01', '2027-01-01', 31)).toThrow(/At most 31/);
  });
});
