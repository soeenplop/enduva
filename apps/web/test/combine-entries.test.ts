// Combining logged foods into a dish (#675, follow-ups #683): the picks are fixed while the dish is named, and the
// naming form saves only once, with a name that isn't blank.
import type { DiaryEntry } from '@enduva/api-client';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CombineBar, canSaveDish, noSelection, type Selection, toggled } from '../src/nutrition/CombineEntries';

const entry = (id: string, name: string): DiaryEntry =>
  ({
    id,
    version: 1,
    date: '2030-01-07',
    meal: 'breakfast',
    foodSource: null,
    foodRef: null,
    name,
    amount: 100,
    amountUnit: 'g',
    nutrients: { energyKcal: 100 },
    dishId: null,
  }) as unknown as DiaryEntry;

describe('toggled', () => {
  const picking: Selection = { active: true, naming: false, ids: new Set(['a']) };

  it('picks and unpicks entries while picking', () => {
    expect([...toggled(picking, 'b').ids]).toEqual(['a', 'b']);
    expect([...toggled(picking, 'a').ids]).toEqual([]);
  });

  it('keeps the picks during the naming step', () => {
    const naming = { ...picking, naming: true };
    expect(toggled(naming, 'b')).toBe(naming);
    expect(toggled(naming, 'a')).toBe(naming);
  });

  it('starts outside the select mode', () => {
    expect(noSelection).toMatchObject({ active: false, naming: false });
  });
});

describe('canSaveDish', () => {
  it('saves a named dish once', () => {
    expect(canSaveDish(false, 'Porridge')).toBe(true);
    expect(canSaveDish(true, 'Porridge')).toBe(false);
  });

  it('refuses a missing or blank name', () => {
    expect(canSaveDish(false, undefined)).toBe(false);
    expect(canSaveDish(false, '')).toBe(false);
    expect(canSaveDish(false, ' \n\t ')).toBe(false);
  });
});

describe('CombineBar', () => {
  const entries = [entry('a', 'Oats'), entry('b', 'Milk')];
  const render = (selection: Selection) =>
    renderToStaticMarkup(
      createElement(CombineBar, { userId: 'u', date: '2030-01-07', entries, selection, onChange: () => undefined }),
    );

  it('asks to pick before the naming step', () => {
    const html = render({ active: true, naming: false, ids: new Set(['a', 'b']) });
    expect(html).toContain('2 selected');
    expect(html).toContain('Next');
  });

  it('falls back to picking when the naming step has too few picks', () => {
    const html = render({ active: true, naming: true, ids: new Set(['a']) });
    expect(html).toContain('Next');
    expect(html).not.toContain('Dish name');
  });
});
