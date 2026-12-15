// The cached session check at Supabase Auth (ADR-0010 → Session check), the share owner check and the mass-deletion
// guard of the Auth reconciliation, with stand-in Auth answers and a fake clock.
import { describe, expect, it } from 'vitest';

import { tripsMassGuard } from '../src/account-deletion/auth-reconcile.js';
import { mirroredSessions } from '../src/auth/revocation-mirror.js';
import { SessionCheck } from '../src/auth/session-check.js';
import type { AuthUser, UserCheck } from '../src/auth/supabase-auth.js';
import { ShareOwnerCheck } from '../src/shares/share-owner-check.js';

const USER = '0000000a-0000-4000-8000-00000000000a';
const OTHER = '0000000b-0000-4000-8000-00000000000b';
const SESSION = '5e551011-0000-4000-8000-000000000001';
const user = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  id: USER,
  email: null,
  appMetadata: {},
  appleSubject: null,
  banned: false,
  createdAt: null,
  ...overrides,
});

/** Auth answering from a queue (the last answer repeats), counting its calls; the clock moves by hand. */
function stand(...answers: UserCheck[]) {
  let clock = 1_000_000;
  const calls = { count: 0 };
  const auth = {
    checkUser: () => {
      calls.count += 1;
      return Promise.resolve(answers.length > 1 ? answers.shift()! : answers[0]!);
    },
  };
  const reports: string[] = [];
  const check = new SessionCheck(auth, {
    now: () => clock,
    onUnavailable: () => reports.push('unavailable'),
    onUnexpected: (status) => reports.push(`unexpected ${status}`),
  });
  const claims = { sub: USER, session_id: SESSION, exp: clock / 1000 + 3600 };
  return {
    check: (overrides: Partial<typeof claims> = {}) => check.check({ ...claims, ...overrides }, 'token'),
    advance: (ms: number) => void (clock += ms),
    calls,
    reports,
  };
}

const ok: UserCheck = { kind: 'ok', user: user() };

describe('SessionCheck', () => {
  it('refuses users Auth created up to the cutover time, and lets later ones in', async () => {
    const cutover = Date.parse('2026-12-20T10:00:00Z');
    const answer = (createdAt: number | null): UserCheck => ({ kind: 'ok', user: user({ createdAt }) });
    const at = (createdAt: number | null) =>
      new SessionCheck({ checkUser: () => Promise.resolve(answer(createdAt)) }, { usersCreatedAfter: cutover });
    const claims = { sub: USER, session_id: SESSION, exp: Date.now() / 1000 + 3600 };
    expect((await at(cutover - 1).check(claims, 'token')).kind).toBe('denied');
    expect((await at(cutover).check(claims, 'token')).kind).toBe('denied');
    expect((await at(null).check(claims, 'token')).kind).toBe('denied');
    expect((await at(cutover + 1).check(claims, 'token')).kind).toBe('ok');
  });

  it('uses a positive answer for 30 seconds, then asks again', async () => {
    const s = stand(ok);
    expect((await s.check()).kind).toBe('ok');
    s.advance(29_999);
    expect((await s.check()).kind).toBe('ok');
    expect(s.calls.count).toBe(1);
    s.advance(1);
    expect((await s.check()).kind).toBe('ok');
    expect(s.calls.count).toBe(2);
  });

  it('remembers a denial until the token expires, and an outage cannot bring the session back', async () => {
    const s = stand(ok, { kind: 'denied' }, { kind: 'unavailable' });
    await s.check();
    s.advance(30_000);
    expect(await s.check()).toEqual({ kind: 'denied' });
    s.advance(60_000);
    expect(await s.check()).toEqual({ kind: 'denied' });
    expect(s.calls.count).toBe(2);
  });

  it('uses a positive up to 5 minutes old while Auth is unavailable, and fails closed after', async () => {
    const s = stand(ok, { kind: 'unavailable' });
    await s.check();
    s.advance(299_999);
    expect((await s.check()).kind).toBe('ok');
    s.advance(1);
    expect(await s.check()).toEqual({ kind: 'unavailable' });
    expect(s.reports).toEqual(['unavailable', 'unavailable']);
  });

  it('never trusts an unexpected answer, and reports it', async () => {
    const s = stand(ok, { kind: 'unexpected', status: 418 });
    await s.check();
    s.advance(30_000);
    expect(await s.check()).toEqual({ kind: 'unavailable' });
    expect(s.reports).toEqual(['unexpected 418']);
  });

  it('binds the cached answer to the user, and denies an answer about another user', async () => {
    const s = stand(ok);
    await s.check();
    // Another user's token with the same session ID isn't served from the cache; Auth's answer is about USER.
    expect(await s.check({ sub: OTHER })).toEqual({ kind: 'denied' });
    expect(s.calls.count).toBe(2);
  });

  it.each([
    ['an outage', { kind: 'unavailable' } as const],
    ['a success', ok],
  ])('lets a denial win over %s that resolves after it', async (_case, late) => {
    let clock = 1_000_000;
    const pending: Array<(answer: UserCheck) => void> = [];
    const check = new SessionCheck(
      { checkUser: () => new Promise<UserCheck>((resolve) => pending.push(resolve)) },
      { now: () => clock },
    );
    const claims = { sub: USER, session_id: SESSION, exp: clock / 1000 + 3600 };
    // A positive past its TTL but within the stale window.
    const first = check.check(claims, 'token');
    pending.shift()!(ok);
    await first;
    clock += 30_000;
    const waiting = check.check(claims, 'token');
    const denying = check.check(claims, 'token');
    const [resolveWaiting, resolveDenying] = [pending.shift()!, pending.shift()!];
    resolveDenying({ kind: 'denied' });
    expect(await denying).toEqual({ kind: 'denied' });
    resolveWaiting(late);
    expect(await waiting).toEqual({ kind: 'denied' });
    // The late answer brought no positive back.
    expect(await check.check(claims, 'token')).toEqual({ kind: 'denied' });
  });

  it('is unavailable without Auth', async () => {
    const check = new SessionCheck(undefined);
    expect(await check.check({ sub: USER, session_id: SESSION, exp: 0 }, 'token')).toEqual({ kind: 'unavailable' });
  });
});

describe('ShareOwnerCheck', () => {
  it('hides the shares of a gone, banned or marked owner, and fails closed when Auth is down', async () => {
    const answers: Array<AuthUser | 'not_found' | Error> = [
      user(),
      'not_found',
      user({ banned: true }),
      user({ appMetadata: { enduva_deletion_requested_at: '2026-12-13T00:00:00Z' } }),
      new Error('down'),
    ];
    let clock = 0;
    const check = new ShareOwnerCheck(
      {
        getUser: () => {
          const next = answers.shift()!;
          return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
        },
      },
      60_000,
      10,
      () => clock,
    );
    expect(await check.check(USER)).toBe('active');
    clock += 59_999;
    expect(await check.check(USER)).toBe('active');
    for (const expected of ['gone', 'gone', 'gone', 'unavailable'] as const) {
      clock += 60_000;
      expect(await check.check(USER)).toBe(expected);
    }
  });
});

describe('Auth reconciliation guard', () => {
  it('lets a few gone accounts through and stops a mass deletion', () => {
    expect(tripsMassGuard(1, 1)).toBe(false);
    expect(tripsMassGuard(5, 5)).toBe(false);
    expect(tripsMassGuard(6, 100)).toBe(false);
    expect(tripsMassGuard(11, 100)).toBe(true);
    expect(tripsMassGuard(6, 60)).toBe(false);
    expect(tripsMassGuard(6, 59)).toBe(true);
  });
});

describe('revocation mirror', () => {
  it('reads only well-formed session IDs', () => {
    const appMetadata = { enduva_ended_sessions: [SESSION, 'nope', 7, null] };
    expect(mirroredSessions(user({ appMetadata }))).toEqual([SESSION]);
    expect(mirroredSessions(user({ appMetadata: { enduva_ended_sessions: 'x' } }))).toEqual([]);
  });
});
