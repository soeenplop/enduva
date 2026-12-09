import type { NutritionGoal } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { goalForm, goalPayload } from '../src/nutrition/goal';

const stored: NutritionGoal = {
  goal: 'lose',
  paceKgPerWeek: 0.33,
  activitySource: 'measure',
  activityLevel: 'light',
  activeEnergyShare: 0.6,
  activeEnergyWindowDays: 3,
  proteinGPerKg: 1.85,
  fatShare: 0.3333,
  updatedAt: '2026-12-08T10:00:00Z',
};

describe('goal form', () => {
  it('shows stored decimals as they are', () => {
    expect(goalForm(stored)).toMatchObject({ pace: '0.33', protein: '1.85', fatPercent: '33.33' });
    expect(goalForm({ ...stored, fatShare: 0.325 }).fatPercent).toBe('32.5');
  });

  it('keeps every untouched value exactly when another field changes', () => {
    const form = { ...goalForm(stored), activityLevel: 'active' as const };
    expect(goalPayload(stored, form)).toEqual({
      goal: 'lose',
      paceKgPerWeek: 0.33,
      activitySource: 'measure',
      activityLevel: 'active',
      activeEnergyShare: 0.6,
      activeEnergyWindowDays: 3,
      proteinGPerKg: 1.85,
      fatShare: 0.3333,
    });
  });

  it('takes changed values at any precision the API accepts', () => {
    const form = { ...goalForm(stored), pace: '0,275', protein: '2.05', fatPercent: '27.5' };
    expect(goalPayload(stored, form)).toMatchObject({ paceKgPerWeek: 0.275, proteinGPerKg: 2.05, fatShare: 0.275 });
  });

  it('sends empty optional fields as null, for the API defaults', () => {
    const form = { ...goalForm(stored), protein: '', fatPercent: ' ' };
    expect(goalPayload(stored, form)).toMatchObject({ proteinGPerKg: null, fatShare: null });
  });

  it('keeps the stored pace for maintain, which the API ignores', () => {
    expect(goalPayload(stored, { ...goalForm(stored), goal: 'maintain' })?.paceKgPerWeek).toBe(0.33);
    expect(goalPayload(undefined, { ...goalForm(undefined), goal: 'maintain' })?.paceKgPerWeek).toBe(0);
  });

  it('builds a new goal from the defaults', () => {
    expect(goalPayload(undefined, { ...goalForm(undefined), goal: 'gain' })).toEqual({
      goal: 'gain',
      paceKgPerWeek: 0.5,
      activitySource: 'estimate',
      activityLevel: 'moderate',
      activeEnergyShare: 0.7,
      activeEnergyWindowDays: 7,
      proteinGPerKg: null,
      fatShare: null,
    });
  });

  it('shows the share in percent and sends it as a tenth (#496)', () => {
    expect(goalForm(stored)).toMatchObject({ activitySource: 'measure', sharePercent: 60, windowDays: 3 });
    const form = { ...goalForm(stored), sharePercent: 30, windowDays: 1 };
    expect(goalPayload(stored, form)).toMatchObject({ activeEnergyShare: 0.3, activeEnergyWindowDays: 1 });
    expect(goalPayload(stored, { ...form, sharePercent: 70 })?.activeEnergyShare).toBe(0.7);
  });

  it('rejects values outside the API ranges', () => {
    const base = goalForm(stored);
    expect(goalPayload(stored, { ...base, pace: '1.2' })).toBeUndefined();
    expect(goalPayload(stored, { ...base, pace: 'fast' })).toBeUndefined();
    expect(goalPayload(stored, { ...base, protein: '0.4' })).toBeUndefined();
    expect(goalPayload(stored, { ...base, fatPercent: '61' })).toBeUndefined();
  });
});
