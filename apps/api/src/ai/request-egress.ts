// How a synchronous AI request (routine and plan generation) egresses: in a transaction of the request's user (the API
// login can't act as the worker), which holds a pooled connection for the call's length, bounded by the runner's
// timeouts and the per-instance generation slots. It takes the user's quota lock, re-checks the quota and then the
// egress gate right before sending, and once more before a retry (each send is one quota call), so concurrent runs
// can't both take the last quota slot and a retry never exceeds it.
import type { Database } from '@enduva/db';

import { type IdentifiedRequest, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { aiEgressAllowed, assertAiSwitchedOn } from './egress.js';
import type { ModelRegistry } from './models.js';
import type { AiDeps, AiEgress } from './run.js';
import { lockAiQuota, withinQuota } from './usage.js';

export function requestEgress(db: Database, claims: NonNullable<IdentifiedRequest['claims']>, quota: number): AiEgress {
  return (_userId, feature, fn) =>
    withRequestUser(db, claims, async (tx) => {
      await assertAiSwitchedOn(tx);
      // The quota lock comes before the gate's account and consent locks (it never waits on them).
      await lockAiQuota(tx);
      if (!(await withinQuota(tx, quota))) throw new ProblemException('ai_quota_exceeded');
      return (await aiEgressAllowed(tx, feature)) ? fn(tx) : undefined;
    });
}

/** The runner's dependencies for a synchronous request: `requestEgress`, and the quota re-checked before a retry. */
export function requestAiDeps(
  db: Database,
  claims: NonNullable<IdentifiedRequest['claims']>,
  quota: number,
  models: ModelRegistry,
): AiDeps {
  return {
    db,
    models,
    egress: requestEgress(db, claims, quota),
    // The egress transaction holds the quota lock and sees the first send's usage row.
    beforeRetry: async (tx) => {
      if (!(await withinQuota(tx, quota))) throw new ProblemException('ai_quota_exceeded');
      return true;
    },
  };
}

/**
 * Synchronous generations in flight on one API instance. Each holds a pooled connection for the model call (up to two
 * minutes), so the cap stays well below the pool size (`DATABASE_POOL_MAX`, 10 by default) and ordinary requests keep
 * their room. One per user: routine and plan generation share the slots.
 */
export class GenerationSlots {
  /** Generations in flight per API instance. */
  static readonly MAX = 3;
  private readonly users = new Set<string>();

  /** Runs `fn` in a slot of the user; `rate_limited` while the user has one or all are taken. */
  async run<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    if (this.users.has(userId) || this.users.size >= GenerationSlots.MAX) throw new ProblemException('rate_limited');
    this.users.add(userId);
    try {
      return await fn();
    } finally {
      this.users.delete(userId);
    }
  }
}

/** Injection token of the instance's `GenerationSlots`. */
export const GENERATION_SLOTS = Symbol('enduva.ai-generation-slots');
