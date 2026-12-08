import type { MedicationPeriod } from '@enduva/api-client';
import { describe, expect, it } from 'vitest';
import { endedOn, medicationForm, medicationPayload } from '../src/nutrition/medication';

const stored: MedicationPeriod = {
  id: '00000000-0000-4000-8000-000000000001',
  substance: 'semaglutide',
  customSubstance: null,
  startDate: '2026-11-01',
  endDate: null,
  doseAmount: 0.25,
  doseUnit: 'mg',
  frequency: 'weekly',
  effect: 'fixed',
  effectValue: -300,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

describe('medication form', () => {
  it('starts a new period today and round-trips a stored one', () => {
    expect(medicationForm(undefined, '2026-12-08')).toMatchObject({ startDate: '2026-12-08', effect: 'none' });
    const { id: _id, createdAt: _c, updatedAt: _u, ...data } = stored;
    expect(medicationPayload(medicationForm(stored, '2026-12-08'))).toEqual(data);
  });

  it('takes decimal commas and drops the value of a `none` effect', () => {
    const form = { ...medicationForm(stored, '2026-12-08'), doseAmount: '0,5', effect: 'none' as const };
    expect(medicationPayload(form)).toMatchObject({ doseAmount: 0.5, effect: 'none', effectValue: null });
  });

  it('needs a name for another substance and trims it', () => {
    const form = { ...medicationForm(stored, '2026-12-08'), substance: 'other' as const };
    expect(medicationPayload(form)).toBeUndefined();
    expect(medicationPayload({ ...form, customSubstance: ' Orforglipron ' })?.customSubstance).toBe('Orforglipron');
  });

  it('refuses values the API would refuse', () => {
    const form = medicationForm(stored, '2026-12-08');
    expect(medicationPayload({ ...form, doseAmount: '0' })).toBeUndefined();
    expect(medicationPayload({ ...form, endDate: '2026-10-31' })).toBeUndefined();
    expect(medicationPayload({ ...form, effectValue: '-1600' })).toBeUndefined();
    expect(medicationPayload({ ...form, effect: 'percent', effectValue: '-60' })).toBeUndefined();
    expect(medicationPayload({ ...form, effect: 'percent', effectValue: '' })).toBeUndefined();
  });

  it('ends a period today, or on its start day if it starts later', () => {
    expect(endedOn(stored, '2026-12-08').endDate).toBe('2026-12-08');
    expect(endedOn({ ...stored, startDate: '2026-12-10' }, '2026-12-08').endDate).toBe('2026-12-10');
  });
});
