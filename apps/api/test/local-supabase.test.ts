import { describe, expect, it } from 'vitest';

import { requireIfAsked } from './local-supabase.js';

describe('local Supabase discovery', () => {
  it('skips quietly without a stack unless CI requires one', () => {
    expect(requireIfAsked(undefined, {})).toBeUndefined();
    expect(requireIfAsked(undefined, { E2E_REQUIRE_SUPABASE: '0' })).toBeUndefined();
    expect(() => requireIfAsked(undefined, { E2E_REQUIRE_SUPABASE: '1' })).toThrow(/E2E_REQUIRE_SUPABASE/);
    expect(requireIfAsked('found', { E2E_REQUIRE_SUPABASE: '1' })).toBe('found');
  });
});
