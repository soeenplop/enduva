import type { DiaryRecentList, Food } from '@enduva/api-client';
import { FOOD_ATTRIBUTIONS } from '@enduva/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { diaryLastLoggedQuery, foodQuery } from '../src/nutrition/queries';
import { m } from '../src/paraglide/messages.js';

import { getLocale } from '../src/paraglide/runtime.js';

const barcode = '3017620422003';
const userId = 'account';
const food: Food = {
  source: 'off',
  ref: barcode,
  locale: 'en',
  name: 'Test hazelnut spread',
  brand: 'Test Brand',
  designation: 'Creamy spread',
  imageUrl: 'https://tiles.enduva.de/images/products/301/762/042/2003/front_en.12.200.jpg',
  quantity: '400 g',
  note: null,
  basis: 'g',
  nutrients: {
    energyKcal: 540,
    energyKj: null,
    protein: 6,
    fat: 31,
    saturatedFat: null,
    carbohydrate: 58,
    sugar: null,
    fibre: null,
    salt: null,
    water: null,
    alcohol: null,
  },
  servings: [],
  attribution: FOOD_ATTRIBUTIONS.off,
};

// `Link` needs a router; a plain anchor with the search params is enough for the static render.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, search, children }: { to: string; search?: Record<string, string>; children: ReactNode }) =>
    createElement('a', { href: search ? `${to}?${new URLSearchParams(search).toString()}` : to }, children),
  useNavigate: () => vi.fn(),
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

const { Route: foodRoute } = await import('../src/routes/nutrition.foods.$source.$ref');
const { Route: logRoute } = await import('../src/routes/nutrition.log.$source.$ref');

describe('successful Open Food Facts barcode routes', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['food page', foodRoute, '/nutrition/foods?q=3017620422003'],
    ['log page', logRoute, '/nutrition/add?date=2026-12-08&amp;meal=lunch&amp;q=3017620422003'],
  ] as const)('shows the text search link on the %s', (_page, route, href) => {
    vi.spyOn(route, 'useRouteContext').mockReturnValue({ userId });
    vi.spyOn(route, 'useParams').mockReturnValue({ source: 'off', ref: barcode });
    if (route === logRoute) {
      vi.spyOn(logRoute, 'useSearch').mockReturnValue({ date: '2026-12-08', meal: 'lunch', via: 'barcode' });
    }

    const client = new QueryClient();
    client.setQueryData(foodQuery(userId, getLocale(), 'off', barcode).queryKey, food);
    const lastLogged: DiaryRecentList = { items: [] };
    client.setQueryData(diaryLastLoggedQuery(userId, 'off', barcode).queryKey, lastLogged);
    const Page = route.options.component;
    if (!Page) throw new Error('Missing barcode route component');
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Page)));

    expect(html).toContain(food.name);
    expect(html).toContain('Test Brand');
    expect(html).toContain('400 g');
    expect(html).toContain('Creamy spread');
    expect(html).toContain('front_en.12.200.jpg');
    expect(html).toContain(`<a href="${href}">${m.food_barcode_search_text()}</a>`);
  });
});
