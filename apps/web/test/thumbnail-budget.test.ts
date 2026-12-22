import { expect, it } from 'vitest';
import { takeThumbnailSlot } from '../src/activities/thumbnail-budget';

it('leaves capacity for manual previews and restores slots individually after a minute', () => {
  for (let i = 0; i < 60; i++) expect(takeThumbnailSlot(i * 100)).toBe(true);
  expect(takeThumbnailSlot(59_999)).toBe(false);
  expect(takeThumbnailSlot(60_000)).toBe(true);
  expect(takeThumbnailSlot(60_001)).toBe(false);
  expect(takeThumbnailSlot(60_100)).toBe(true);
});
