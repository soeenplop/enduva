import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { isWholePackage, snapshot, wholePackage } from '../src/nutrition/diary';
import { WholePackageButton } from '../src/nutrition/WholePackageButton';

// The "whole package" amount option when logging a food (issue #676).

const nutella = {
  basis: 'g' as const,
  servings: [
    { unit: 'portion' as const, grams: 15 },
    { unit: 'package' as const, grams: 400 },
  ],
};
const milk = { basis: 'ml' as const, servings: [{ unit: 'package' as const, grams: 1000 }] };
const apple = { basis: 'g' as const, servings: [{ unit: 'piece' as const, grams: 150 }] };

describe('wholePackage', () => {
  it('is 1 × the package serving with its g or ml', () => {
    expect(wholePackage(nutella)).toEqual({ portion: { unit: 'package', count: 1 }, amount: 400 });
    expect(wholePackage(milk)?.amount).toBe(1000);
  });

  it('is undefined without a known package size', () => {
    expect(wholePackage(apple)).toBeUndefined();
    expect(wholePackage({ servings: [] })).toBeUndefined();
    expect(wholePackage({ servings: [{ unit: 'package', grams: 0 }] })).toBeUndefined();
  });

  it('logs the nutrients of the whole package', () => {
    const amount = wholePackage(nutella)!.amount;
    expect(snapshot({ energyKcal: 539, protein: 6.3 }, amount)).toMatchObject({ energyKcal: 2156, protein: 25.2 });
  });

  it('recognises exactly one package', () => {
    expect(isWholePackage('package', 1)).toBe(true);
    expect(isWholePackage('package', 0.5)).toBe(false);
    expect(isWholePackage('portion', 1)).toBe(false);
    expect(isWholePackage('base', 1)).toBe(false);
    expect(isWholePackage('package', undefined)).toBe(false);
  });
});

describe('WholePackageButton', () => {
  const render = (food: typeof nutella | typeof milk | typeof apple, unit: 'base' | 'package', count?: number) =>
    renderToStaticMarkup(createElement(WholePackageButton, { food, unit, count, onSelect: () => {} }));

  it('shows the package amount and is pressed for one whole package', () => {
    const html = render(nutella, 'package', 1);
    expect(html).toContain('Whole package');
    expect(html).toContain('400 g');
    expect(html).toContain('aria-pressed="true"');
  });

  it('is not pressed for another amount and shows ml for liquids', () => {
    expect(render(nutella, 'base', 100)).toContain('aria-pressed="false"');
    expect(render(milk, 'package', 2)).toContain('1,000 ml');
  });

  it('is hidden without a known package size', () => {
    expect(render(apple, 'base', 100)).toBe('');
  });
});
