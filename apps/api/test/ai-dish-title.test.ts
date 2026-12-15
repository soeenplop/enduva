// Dish title suggestions (#675) against recorded fixtures: only the food names are sent, in the user's language, and
// the model's title is cleaned of quotes and a trailing full stop; an empty or overlong title counts as no answer.
import type { Database } from '@enduva/db';
import { describe, expect, it, vi } from 'vitest';

import { cleanDishTitle, dishTitlePrompt } from '../src/ai/prompts/dish-title.js';
import { runPrompt } from '../src/ai/run.js';
import { fixtureModels, loadRecording, replay } from './ai-fixtures.js';

vi.mock('../src/ai/egress.js', () => ({
  withAiEgress: async (_db: unknown, _userId: string, _feature: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => ({ rows: [] }) }),
}));

const USER = '00000000-0000-4000-8000-000000000001';

async function suggest(name: string, locale: 'de' | 'en', names: string[]) {
  const model = replay(loadRecording(name, dishTitlePrompt));
  const outcome = await runPrompt({ db: {} as Database, models: fixtureModels(model) }, dishTitlePrompt, {
    userId: USER,
    input: { names },
    locale,
    accept: (output) => cleanDishTitle(output) !== undefined,
  });
  if (outcome.status !== 'done') throw new Error('not done');
  expect(outcome.prompt).toBe('dish-title@1');
  expect(model.doGenerateCalls).toHaveLength(1);
  return cleanDishTitle(outcome.output);
}

describe('dish title prompt', () => {
  it('names a German breakfast from its foods', async () => {
    expect(await suggest('dish-title-de', 'de', ['Haferflocken', 'Milch', 'Banane', 'Honig'])).toBe(
      'Haferbrei mit Banane und Honig',
    );
  });

  it('strips quotes and the full stop from an English title', async () => {
    expect(await suggest('dish-title-en', 'en', ['Chicken breast', 'Basmati rice', 'Curry sauce'])).toBe(
      'Chicken curry with rice',
    );
  });

  it('sends nothing but the names', () => {
    const rendered = dishTitlePrompt.render({ names: ['Reis', 'Linsen'] }, 'de');
    expect(rendered.prompt).toBe('Foods:\n- Reis\n- Linsen');
    expect(rendered.image).toBeUndefined();
  });

  it('refuses an empty or overlong title', () => {
    expect(cleanDishTitle({ title: ' „“ ' })).toBeUndefined();
    expect(cleanDishTitle({ title: 'x'.repeat(81) })).toBeUndefined();
    expect(cleanDishTitle({ title: '  Linsen   Dal ' })).toBe('Linsen Dal');
  });
});
