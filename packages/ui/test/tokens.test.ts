import { expect, test } from 'vitest';
import { tokens } from '../src/tokens.js';
import { contrast } from './contrast.js';

for (const [mode, colors] of Object.entries(tokens.colors)) {
  test(`${mode} text pairs meet the WCAG AA normal-text threshold`, () => {
    function check(foreground: keyof typeof colors, background: keyof typeof colors) {
      expect(contrast(colors[foreground], colors[background]), `${foreground} on ${background}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    for (const foreground of ['text', 'muted', 'accent', 'success', 'warning', 'danger'] as const) {
      check(foreground, 'surface');
      check(foreground, 'background');
    }
    check('onPrimary', 'primary');
    check('onAccent', 'accent');
  });
}
