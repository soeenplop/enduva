import { deletionRequested } from '../auth/revocation-mirror.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';

export type OwnerState = 'active' | 'gone' | 'unavailable';

interface Entry {
  readonly state: 'active' | 'gone';
  readonly at: number;
}

/**
 * Whether a public share's owner still exists at Supabase Auth and isn't banned or marked for deletion (ADR-0010 →
 * Public shares), cached per owner for 60 seconds. A deletion or ban made in the Supabase dashboard therefore hides a
 * share within a minute; one made through our API or ops command is hidden at once by our own tables. Fails closed:
 * without Auth and without a fresh answer, the state is `unavailable` and nothing is served.
 */
export class ShareOwnerCheck {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly auth: Pick<SupabaseAuth, 'getUser'> | undefined,
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  async check(userId: string): Promise<OwnerState> {
    const cached = this.entries.get(userId);
    if (cached !== undefined && this.now() - cached.at < this.ttlMs) return cached.state;
    if (this.auth === undefined) return 'unavailable';
    let state: Entry['state'];
    try {
      const user = await this.auth.getUser(userId);
      state = user === 'not_found' || user.banned || deletionRequested(user) ? 'gone' : 'active';
    } catch {
      // A denial is never replaced by an older positive: the cached entry is dropped on any failure.
      this.entries.delete(userId);
      return 'unavailable';
    }
    this.entries.delete(userId);
    if (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(userId, { state, at: this.now() });
    return state;
  }
}
