import { expect, test } from 'vitest';
import { fjord } from '../src/fjord.js';
import { contrast } from './contrast.js';

for (const [mode, colors] of Object.entries(fjord.colors)) {
  test(`Fjord ${mode}: text pairs meet WCAG AA, graphics reach 3:1`, () => {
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
    // Non-text contrast (WCAG 1.4.11): the accent on cards and the outline used as a data series.
    check('accent', 'surface', 3);
    check('outline', 'surface', 3);
  });
}

test('Fjord light and dark define the same color tokens', () => {
  expect(Object.keys(fjord.colors.dark)).toEqual(Object.keys(fjord.colors.light));
});
