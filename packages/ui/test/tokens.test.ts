import { expect, test } from 'vitest';
import { tokens } from '../src/tokens.js';
import { contrast } from './contrast.js';

for (const [mode, colors] of Object.entries(tokens.colors)) {
  test(`${mode}: text pairs meet WCAG AA, graphics reach 3:1`, () => {
    function check(foreground: keyof typeof colors, background: keyof typeof colors, minimum = 4.5) {
      expect(contrast(colors[foreground], colors[background]), `${foreground} on ${background}`).toBeGreaterThanOrEqual(
        minimum,
      );
    }
    for (const background of ['background', 'surface', 'surfaceMuted'] as const) {
      for (const foreground of ['text', 'muted', 'primary', 'secondary', 'success', 'warning', 'danger'] as const) {
        check(foreground, background);
      }
    }
    check('onPrimary', 'primary');
    check('onPrimaryContainer', 'primaryContainer');
    check('onSecondary', 'secondary');
    check('onAccent', 'accent');
    // Non-text contrast (WCAG 1.4.11): the accent on cards and the outline used as a data series.
    check('accent', 'surface', 3);
    check('outline', 'surface', 3);
  });
}

test('light and dark define the same color tokens', () => {
  expect(Object.keys(tokens.colors.dark)).toEqual(Object.keys(tokens.colors.light));
});
