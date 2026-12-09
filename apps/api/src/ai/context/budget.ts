// The size budget of an AI context (#518): a hard cap on the serialized context, met by dropping whole optional blocks
// in a fixed order. The same data therefore always gives the same request, and what is dropped first is what an
// analysis can best do without.

/** Default cap on a context's JSON, in characters: about 4k tokens. */
export const CONTEXT_MAX_CHARS = 16_000;

/** The context's required blocks alone exceed the cap: nothing is sent. */
export class ContextTooLarge extends Error {
  override readonly name = 'ContextTooLarge';

  constructor(size: number, max: number) {
    super(`AI context of ${size} characters exceeds the cap of ${max}`);
  }
}

export interface Budgeted<T> {
  readonly context: T;
  /** The blocks dropped to meet the cap, in the order they were dropped. */
  readonly dropped: readonly (keyof T)[];
}

/**
 * Drops the blocks named in `dropOrder` (first named, first dropped) until `context`'s JSON is at most `maxChars`.
 * Blocks not named are required: if they alone exceed the cap, `ContextTooLarge` is thrown. Key order is kept.
 */
export function fitToBudget<T extends object>(
  context: T,
  dropOrder: readonly (keyof T)[],
  maxChars: number = CONTEXT_MAX_CHARS,
): Budgeted<T> {
  let current: T = context;
  const dropped: (keyof T)[] = [];
  for (const key of dropOrder) {
    if (JSON.stringify(current).length <= maxChars) break;
    if (current[key] === undefined) continue;
    const { [key]: _removed, ...rest } = current;
    current = rest as T;
    dropped.push(key);
  }
  const size = JSON.stringify(current).length;
  if (size > maxChars) throw new ContextTooLarge(size, maxChars);
  return { context: current, dropped };
}
