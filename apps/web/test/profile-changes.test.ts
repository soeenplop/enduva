import { describe, expect, it } from 'vitest';
import { profileChanges } from '../src/profile/changes';
import type { Profile } from '../src/profile/functions';

const me = {
  displayName: 'Ada',
  birthDate: null,
  sex: null,
  heightCm: 171.5,
  locale: 'en',
  timeZone: 'Europe/Berlin',
  goals: [],
  loadModel: 'trimp',
} as unknown as Profile['me'];

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    displayName: 'Ada',
    locale: 'en',
    timeZone: 'Europe/Berlin',
    ...fields,
  }))
    data.set(name, value);
  return data;
}

describe('profileChanges (#516)', () => {
  it('sends a changed or cleared height with the health-data consent', () => {
    expect(profileChanges(form({ heightCm: '172' }), me, true)).toEqual({ heightCm: 172 });
    expect(profileChanges(form({ heightCm: '' }), me, true)).toEqual({ heightCm: null });
  });

  it('never sends the height without the consent, whatever the form or the cached profile holds', () => {
    expect(profileChanges(form({ heightCm: '172', displayName: 'Ada R.' }), me, false)).toEqual({
      displayName: 'Ada R.',
    });
    expect(profileChanges(form({}), me, false)).toEqual({});
  });
});

it('preserves retailer order and supports resetting the market', () => {
  const foodSearch = { country: 'DE', retailers: ['ALDI', 'REWE'] };
  expect(profileChanges(form({ foodCountry: 'DE', retailers: ' ALDI, REWE, ' }), me, false)).toEqual({ foodSearch });
  expect(profileChanges(form({ foodCountry: 'DACH', retailers: '' }), { ...me, foodSearch }, false)).toEqual({
    foodSearch: { country: 'DACH', retailers: [] },
  });
});

it('sends the load model only when it changed (#699)', () => {
  expect(profileChanges(form({ loadModel: 'trimp' }), me, false)).toEqual({});
  expect(profileChanges(form({ loadModel: 'tss' }), me, false)).toEqual({ loadModel: 'tss' });
});
