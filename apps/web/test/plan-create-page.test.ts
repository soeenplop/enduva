// "Create plan" page state (#695, follow-ups #700): a late draft load never replaces an in-flight generation (or its
// outcome), and continuing from the resume card clears any earlier discard error.
import type { TrainingPlanDetail } from '@enduva/api-client';
import { createElement, isValidElement, type FormEvent, type ReactElement, type ReactNode, type Reducer } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanGenerateResult } from '../src/plan/generate.functions';
import { m } from '../src/paraglide/messages.js';
import type { Outcome } from '../src/strength/outcome';

const {
  discardTrainingPlan,
  generateTrainingPlan,
  hooks,
  invalidateQueries,
  keepTrainingPlan,
  loadPlanDraft,
  navigate,
} = vi.hoisted(() => ({
  discardTrainingPlan: vi.fn(),
  generateTrainingPlan: vi.fn(),
  hooks: {
    active: false,
    slots: [] as unknown[],
    cursor: 0,
    effects: [] as { deps: readonly unknown[] | undefined; cleanup?: (() => void) | undefined }[],
    effectCursor: 0,
    pendingEffects: [] as (() => void)[],
  },
  invalidateQueries: vi.fn(),
  keepTrainingPlan: vi.fn(),
  loadPlanDraft: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries }),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, hash, children }: { to: string; hash?: string; children: ReactNode }) =>
    createElement('a', { href: hash === undefined ? to : `${to}#${hash}` }, children),
  useNavigate: () => navigate,
}));

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const useState = <S>(initial: S | (() => S)): [S, (next: S | ((prev: S) => S)) => void] => {
    if (!hooks.active) return react.useState(initial);
    const idx = hooks.cursor++;
    if (idx >= hooks.slots.length) {
      hooks.slots.push(typeof initial === 'function' ? (initial as () => S)() : initial);
    }
    const set = (next: S | ((prev: S) => S)) => {
      const current = hooks.slots[idx] as S;
      hooks.slots[idx] = typeof next === 'function' ? (next as (prev: S) => S)(current) : next;
    };
    return [hooks.slots[idx] as S, set];
  };
  const useReducer = <S, A>(reducer: Reducer<S, A>, initial: S): [S, (action: A) => void] => {
    if (!hooks.active) return react.useReducer(reducer, initial);
    const idx = hooks.cursor++;
    if (idx >= hooks.slots.length) hooks.slots.push(initial);
    const dispatch = (action: A) => {
      hooks.slots[idx] = reducer(hooks.slots[idx] as S, action);
    };
    return [hooks.slots[idx] as S, dispatch];
  };
  const useRef = <T>(initial: T): { current: T } => {
    if (!hooks.active) return react.useRef(initial);
    const idx = hooks.cursor++;
    if (idx >= hooks.slots.length) hooks.slots.push({ current: initial });
    return hooks.slots[idx] as { current: T };
  };
  const useEffect = (effect: () => void | (() => void), deps?: readonly unknown[]) => {
    if (!hooks.active) return react.useEffect(effect, deps);
    const idx = hooks.effectCursor++;
    const prev = hooks.effects[idx];
    const changed =
      prev === undefined ||
      deps === undefined ||
      prev.deps === undefined ||
      deps.some((dep, i) => !Object.is(dep, prev.deps![i]));
    if (changed) {
      hooks.pendingEffects.push(() => {
        prev?.cleanup?.();
        const cleanup = effect();
        hooks.effects[idx] = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
      });
    }
  };
  return { ...react, default: react, useEffect, useReducer, useRef, useState };
});

vi.mock('../src/components/form', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/components/form')>()),
  useHydrated: () => true,
}));

vi.mock('../src/plan/generate.functions', () => ({
  discardTrainingPlan,
  generateTrainingPlan,
  keepTrainingPlan,
  loadPlanDraft,
}));

const { CreatePlan } = await import('../src/routes/plan_.new');
const { DraftResume } = await import('../src/plan/PlanDraft');

const userId = '00000000-0000-4000-8000-000000000001';
const today = '2030-01-07';

const draft = (id: string, name: string): TrainingPlanDetail => ({
  id,
  name,
  goal: 'First half marathon in April',
  focus: 'endurance',
  status: 'draft',
  source: 'ai',
  startDate: '2030-01-07',
  endDate: '2030-01-13',
  aiPrompt: 'plan-generation@1',
  aiModel: 'fixture-model',
  createdAt: '2030-01-01T00:00:00.000Z',
  updatedAt: '2030-01-01T00:00:00.000Z',
  sessions: [],
});

const earlierDraft = draft('00000000-0000-4000-8000-00000000000a', 'Earlier Draft');
const generatedDraft = draft('00000000-0000-4000-8000-00000000000b', 'Fresh Plan');

function flushEffects() {
  while (hooks.pendingEffects.length > 0) {
    const run = hooks.pendingEffects.shift()!;
    run();
  }
}

function renderHtml(): string {
  hooks.active = true;
  hooks.cursor = 0;
  hooks.effectCursor = 0;
  try {
    const html = renderToStaticMarkup(createElement(CreatePlan, { userId, today })).replaceAll('&#x27;', "'");
    flushEffects();
    return html;
  } finally {
    hooks.active = false;
  }
}

function renderTree(): ReactNode {
  hooks.active = true;
  hooks.cursor = 0;
  hooks.effectCursor = 0;
  try {
    const tree = CreatePlan({ userId, today });
    flushEffects();
    return tree;
  } finally {
    hooks.active = false;
  }
}

function findElement<P>(node: ReactNode, match: (el: ReactElement) => boolean): ReactElement<P> | null {
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[]) {
      const found = findElement<P>(child, match);
      if (found !== null) return found;
    }
    return null;
  }
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (match(node)) return node as unknown as ReactElement<P>;
  return findElement<P>(node.props.children, match);
}

beforeEach(() => {
  vi.resetAllMocks();
  hooks.slots = [];
  hooks.effects = [];
  hooks.pendingEffects = [];
  invalidateQueries.mockResolvedValue(undefined);
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('CreatePlan', () => {
  it('keeps the generating view when loadPlanDraft finishes after generation starts', async () => {
    const loaded = Promise.withResolvers<Outcome<TrainingPlanDetail | null>>();
    const generated = Promise.withResolvers<PlanGenerateResult>();
    loadPlanDraft.mockReturnValue(loaded.promise);
    generateTrainingPlan.mockReturnValue(generated.promise);

    renderHtml();
    expect(loadPlanDraft).toHaveBeenCalledExactlyOnceWith({ data: { userId } });

    const form = findElement<{ onSubmit: (e: FormEvent) => void }>(renderTree(), (el) => el.type === 'form');
    if (form === null) throw new Error('Missing generation form');
    form.props.onSubmit({ preventDefault: () => undefined } as FormEvent);

    expect(renderHtml()).toContain(m.plan_generate_pending());

    loaded.resolve({ ok: true, data: earlierDraft });
    await flush();

    const duringGeneration = renderHtml();
    expect(duringGeneration).toContain(m.plan_generate_pending());
    expect(duringGeneration).not.toContain(m.plan_generate_resume_title());
    expect(duringGeneration).not.toContain(earlierDraft.name);

    generated.resolve({ ok: true, plan: generatedDraft });
    await flush();

    const afterGeneration = renderHtml();
    expect(afterGeneration).toContain(generatedDraft.name);
    expect(afterGeneration).not.toContain(earlierDraft.name);
    expect(afterGeneration).not.toContain(m.plan_generate_resume_title());
  });

  it('keeps a generation error on screen when loadPlanDraft arrives afterwards', async () => {
    const loaded = Promise.withResolvers<Outcome<TrainingPlanDetail | null>>();
    loadPlanDraft.mockReturnValue(loaded.promise);
    generateTrainingPlan.mockResolvedValue({ ok: false, error: 'quota_exceeded' });

    renderHtml();
    const form = findElement<{ onSubmit: (e: FormEvent) => void }>(renderTree(), (el) => el.type === 'form');
    if (form === null) throw new Error('Missing generation form');
    form.props.onSubmit({ preventDefault: () => undefined } as FormEvent);
    await vi.waitFor(() => expect(renderHtml()).toContain(m.plan_generate_quota()));

    loaded.resolve({ ok: true, data: earlierDraft });
    await flush();

    const afterLateDraft = renderHtml();
    expect(afterLateDraft).toContain(m.plan_generate_quota());
    expect(afterLateDraft).not.toContain(m.plan_generate_resume_title());
  });

  it('clears a stale discard_failed alert when continuing from the resume card', async () => {
    loadPlanDraft.mockResolvedValue({ ok: true, data: earlierDraft });
    discardTrainingPlan.mockResolvedValue({ ok: false, error: 'unavailable' });

    renderHtml();
    await vi.waitFor(() => expect(renderHtml()).toContain(m.plan_generate_resume_title()));

    const resume = findElement<{ onContinue: () => void; onDiscard: () => void }>(
      renderTree(),
      (el) => el.type === DraftResume,
    );
    if (resume === null) throw new Error('Missing DraftResume');
    resume.props.onDiscard();
    await vi.waitFor(() => expect(renderHtml()).toContain(m.plan_generate_discard_error()));

    const afterFailure = findElement<{ onContinue: () => void }>(renderTree(), (el) => el.type === DraftResume);
    if (afterFailure === null) throw new Error('Missing DraftResume after failed discard');
    afterFailure.props.onContinue();

    const preview = renderHtml();
    expect(preview).toContain(earlierDraft.name);
    expect(preview).toContain(m.plan_generate_keep());
    expect(preview).not.toContain(m.plan_generate_discard_error());
    expect(preview).not.toContain('role="alert"');
  });
});
