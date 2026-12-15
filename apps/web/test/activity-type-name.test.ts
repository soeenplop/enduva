import { describe, expect, it } from 'vitest';
import { activityTypeName, sportIcon } from '../src/activities/ui';
import { m } from '../src/paraglide/messages.js';

describe('activityTypeName', () => {
  it('names another sport by its subtype', () => {
    expect(activityTypeName('other', 'padel')).toBe(m.sport_other_padel());
    expect(activityTypeName('other', 'table_tennis')).toBe(m.sport_other_table_tennis());
    expect(m.sport_other_table_tennis({}, { locale: 'de' })).toBe('Tischtennis');
  });

  it('falls back to the sport for an unknown or missing subtype', () => {
    expect(activityTypeName('other', 'other')).toBe(m.sport_other());
    expect(activityTypeName('other', 'constructor')).toBe(m.sport_other());
    expect(activityTypeName('other', null)).toBe(m.sport_other());
    expect(activityTypeName('run', 'trail')).toBe(m.sport_run());
  });

  it('gives other sports a generic icon', () => {
    expect(sportIcon.other).toBe('sports');
  });
});
