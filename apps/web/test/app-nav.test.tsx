import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AppNavItems } from '../src/components/AppNav';

// The shell's navigation marks the section of the page shown, also on its sub-pages outside the section's route
// (`/plan/new` is `plan_.new`, not a child of `/plan`) and whatever the search (#695).

const root = createRootRoute({
  component: () => createElement('ul', null, createElement(AppNavItems), createElement(Outlet)),
});
const page = (path: string, validateSearch?: (search: Record<string, unknown>) => object) =>
  createRoute({ getParentRoute: () => root, path, component: () => null, ...(validateSearch && { validateSearch }) });
const routeTree = root.addChildren([
  ...['/', '/endurance', '/strength', '/nutrition', '/analysis', '/coach', '/summary', '/profile'].map((p) => page(p)),
  page('/plan', (search) => (typeof search['week'] === 'string' ? { week: search['week'] } : {})),
  page('/plan_/new'),
]);

async function currentSection(url: string): Promise<string[]> {
  const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [url] }), isServer: true });
  await router.load();
  const html = renderToString(createElement(RouterProvider, { router }));
  return [...html.matchAll(/<a [^>]*>/g)]
    .map((a) => a[0])
    .filter((a) => a.includes('aria-current="page"'))
    .map((a) => /href="([^"]*)"/.exec(a)![1]!);
}

describe('AppNavItems', () => {
  it('marks Plan on the plan calendar, any of its weeks and on "Create plan"', async () => {
    expect(await currentSection('/plan')).toEqual(['/plan']);
    expect(await currentSection('/plan?week=2030-01-07')).toEqual(['/plan']);
    expect(await currentSection('/plan/new')).toEqual(['/plan']);
  });

  it('marks Today only on its own page', async () => {
    expect(await currentSection('/')).toEqual(['/']);
    expect(await currentSection('/coach')).toEqual(['/coach']);
  });
});
