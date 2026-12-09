import { afterEach, expect, it, vi } from 'vitest';
import { subscribeToToday, todayLine } from '../src/components/Today';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(['focus', 'visibilitychange'])('refreshes the date after midnight on %s', (event) => {
  const window = new EventTarget();
  const document = new EventTarget();
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 29, 23, 59));
  const initial = todayLine();
  const onChange = vi.fn(todayLine);
  const unsubscribe = subscribeToToday(onChange);

  vi.setSystemTime(new Date(2026, 10, 30, 0, 1));
  const target = event === 'focus' ? window : document;
  target.dispatchEvent(new Event(event));
  expect(onChange).toHaveReturnedWith(todayLine());
  expect(todayLine()).not.toBe(initial);

  unsubscribe();
  target.dispatchEvent(new Event(event));
  expect(onChange).toHaveBeenCalledTimes(1);
});
