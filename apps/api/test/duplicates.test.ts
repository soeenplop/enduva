import type { DuplicateRecording } from '@enduva/contracts';
import { expect, it } from 'vitest';
import { preferRecording } from '../src/activities/duplicates.js';

const fit: DuplicateRecording = {
  id: 'a',
  tag: 'a',
  sport: 'run',
  source: 'fit',
  device: null,
  startedAt: '2026-05-14T05:31:00Z',
  durationS: 30996,
  distanceM: 60000,
  samples: 0,
  channels: 0,
  laps: 0,
  route: false,
  metrics: 2,
};
const health: DuplicateRecording = { ...fit, id: 'b', source: 'healthkit' };
it('prefers measured detail in either order and uses the file source only to break ties', () => {
  expect(preferRecording(fit, health)).toBe(true);
  for (const extra of [{ route: true }, { samples: 800 }, { channels: 2 }, { laps: 60 }, { metrics: 3 }]) {
    expect(preferRecording({ ...health, ...extra }, fit)).toBe(true);
    expect(preferRecording(fit, { ...health, ...extra })).toBe(false);
  }
});
