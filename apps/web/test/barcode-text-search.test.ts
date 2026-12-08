import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { m } from '../src/paraglide/messages.js';

// `Link` needs a router; a plain anchor with the search params is enough for the static render.
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search, children }: { to: string; search: Record<string, string>; children: unknown }) =>
    createElement('a', { href: `${to}?${new URLSearchParams(search).toString()}` }, children as never),
}));
const { BarcodeTextSearch } = await import('../src/nutrition/BarcodeTextSearch');

describe('BarcodeTextSearch', () => {
  it('searches the food catalog for the barcode as text', () => {
    const html = renderToStaticMarkup(createElement(BarcodeTextSearch, { barcode: '3017620422003' }));
    expect(html).toContain('href="/nutrition/foods?q=3017620422003"');
    expect(html).toContain(m.food_barcode_search_text());
  });

  it('stays on the add flow of the day and meal from the log page', () => {
    const html = renderToStaticMarkup(
      createElement(BarcodeTextSearch, { barcode: '3017620422003', log: { date: '2026-12-08', meal: 'lunch' } }),
    );
    expect(html).toContain('href="/nutrition/add?date=2026-12-08&amp;meal=lunch&amp;q=3017620422003"');
  });
});
