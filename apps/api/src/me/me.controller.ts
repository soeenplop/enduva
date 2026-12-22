import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { AccountDeletion, type Me, MeUpdate } from '@enduva/contracts';
import { type Database, profiles, userSettings, type Transaction } from '@enduva/db';
import { and, eq, sql } from 'drizzle-orm';
import type { Response } from 'express';

import { lockAccountStatus } from '../account-deletion/purge.js';
import { SUPABASE_AUTH } from '../auth/auth.guard.js';
import { endRequestSession, mirrorRevocation } from '../auth/end-session.js';
import { markDeletionAtAuth } from '../auth/revocation-mirror.js';
import type { SupabaseAuth } from '../auth/supabase-auth.js';
import { assertHealthDataConsent } from '../consent/consent.js';
import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, RequestTx } from '../db/request-transaction.js';
import { accountDeletionEventId, recordPrivacyEvent } from '../privacy-log/log.js';
import { ProblemException } from '../problem/problem.js';
import { healthDataVisible } from '../sync/entity.js';
import { requestRecompute } from '../training-load/activity-load.js';
import { etag, ifMatchVersion } from './etag.js';

const meColumns = {
  id: profiles.userId,
  displayName: profiles.displayName,
  birthDate: profiles.birthDate,
  sex: profiles.sex,
  heightCm: profiles.heightCm,
  goals: profiles.goals,
  preferences: { weekStart: userSettings.weekStart, units: userSettings.units, waterMl: userSettings.waterMl },
  appleStatus: userSettings.appleStatus,
  foodSearch: profiles.foodSearch,
  locale: profiles.locale,
  localeChosen: sql<boolean>`${profiles.localeSetAt} is not null`,
  timeZone: profiles.timeZone,
  hrMaxFormula: profiles.hrMaxFormula,
  loadModel: profiles.loadModel,
  role: profiles.role,
  onboardingCompletedAt: profiles.onboardingCompletedAt,
  version: profiles.version,
};

const ownProfile = eq(profiles.userId, sql`app.current_user_id()`);

/**
 * The ETag variant of a profile shown without its health data. Its tag differs from the full one at the same version,
 * so a conditional GET after the consent changes gets the profile again, not `304`; `If-Match` takes either.
 */
const WITHOUT_HEALTH_DATA = 'without-health-data';

/**
 * The profile as the user may see it now, with its ETag: the height is health data (task 0.13a), so it is `null`
 * while the user has no active `health_data` consent, like the other health-data reads.
 */
async function shown(tx: Transaction, me: Me): Promise<{ readonly me: Me; readonly etag: string }> {
  if (await healthDataVisible(tx)) return { me, etag: etag(me.id, me.version) };
  return { me: { ...me, heightCm: null }, etag: etag(me.id, me.version, WITHOUT_HEALTH_DATA) };
}

/**
 * The response body, as the contract's `Me` schema describes it. `role` is changed only by an operator (ADR-0002).
 * PostgreSQL allows `infinity`/`-infinity` in the `timestamptz` column, which Drizzle maps to an invalid `Date`: it is
 * sent as `null`, as `JSON.stringify` did before (`toISOString()` would throw and answer 500).
 */
export function toMe(
  row: Omit<Me, 'onboardingCompletedAt' | 'appleStatus'> & { appleStatus?: Me['appleStatus'] | null } & {
    onboardingCompletedAt: Date | null;
  },
): Me {
  const at = row.onboardingCompletedAt;
  const { appleStatus, ...rest } = row;
  return {
    ...rest,
    ...(appleStatus ? { appleStatus } : {}),
    onboardingCompletedAt: at === null || Number.isNaN(at.getTime()) ? null : at.toISOString(),
  };
}

@Controller('me')
export class MeController {
  constructor(
    @Inject(SUPABASE_AUTH) private readonly auth: SupabaseAuth | undefined,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  /**
   * Signs this session out (ADR-0010 → Session check): ends it in our tables, so every token of it is refused from the
   * commit on whatever Auth's cached verdict says, records it in the Auth revocation mirror first and ends it at Auth
   * after the commit. Only this session: the account's other sessions and devices stay. Clients call it before their
   * own Auth logout; `503 auth_unavailable` while Auth is unreachable, and nothing changes.
   */
  @Post('sign-out')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async signOut(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest): Promise<void> {
    const sessionId = request.claims?.['session_id'];
    if (typeof sessionId !== 'string') throw new ProblemException('unauthorized');
    await lockAccountStatus(tx, 'exclusive');
    await mirrorRevocation(this.auth, request.claims!.sub, [sessionId]);
    await endRequestSession(tx, request, this.auth, this.db);
  }

  /** The profile of the token's user. The request transaction has already checked the session and created it. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Res({ passthrough: true }) response: Response): Promise<Me> {
    const [me] = await tx
      .select(meColumns)
      .from(profiles)
      .innerJoin(userSettings, eq(userSettings.userId, profiles.userId))
      .where(ownProfile);
    // RLS shows only the user's own row, which the account check created: missing means it was deleted meanwhile.
    if (me === undefined) throw new ProblemException('unauthorized');
    const view = await shown(tx, toMe(me));
    response.setHeader('ETag', view.etag);
    return view.me;
  }

  /**
   * Partial update of the user-editable fields. `If-Match` with the ETag from `GET` is required, so a stale client
   * can't overwrite a change made on another device: missing `428 precondition_required`; outdated, another user's,
   * weak, `*` or a list `412 precondition_failed`. An invalid body is a bare `400 bad_request` that echoes no input.
   * Setting body data without an active `health_data` consent is `403 consent_required`.
   */
  @Patch()
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() request: IdentifiedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<Me> {
    if (ifMatch === undefined) throw new ProblemException('precondition_required');
    const parsed = MeUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const userId = request.claims?.sub;
    const version = userId === undefined ? undefined : ifMatchVersion(ifMatch, userId, 'me', [WITHOUT_HEALTH_DATA]);
    if (version === undefined) throw new ProblemException('precondition_failed');
    const { onboardingCompleted, clearFields, preferences, appleStatus, ...fields } = parsed.data;
    for (const key of clearFields ?? []) {
      if (fields[key] !== undefined) throw new ProblemException('bad_request');
      fields[key] = null;
    }
    // Body data is health data (task 0.13a): setting it needs the consent; clearing it doesn't.
    if (fields.heightCm !== undefined && fields.heightCm !== null) await assertHealthDataConsent(tx);
    const [me] = await tx
      .update(profiles)
      .set({
        // Even a settings-only patch takes the profile version lock and advances its ETag.
        timeZone: profiles.timeZone,
        ...fields,
        // A locale sent is the user's choice, also when it equals the default (#517).
        ...(fields.locale === undefined ? {} : { localeSetAt: sql`now()` }),
        ...(onboardingCompleted === true
          ? { onboardingCompletedAt: sql`coalesce(${profiles.onboardingCompletedAt}, now())` }
          : {}),
      })
      .where(and(ownProfile, eq(profiles.version, version)))
      .returning({ id: profiles.userId });
    if (me === undefined) throw new ProblemException('precondition_failed');
    if (preferences || appleStatus) {
      await tx
        .update(userSettings)
        .set({ ...preferences, appleStatus })
        .where(eq(userSettings.userId, me.id));
    }
    // The load model, the sex (TRIMP^exp's coefficients) and the birth date (age-based HRmax/LTHR estimates) change
    // how sessions are scored (#699): the recompute job refreshes the loads whose inputs changed and rewrites the
    // series from the start. Unchanged loads stay.
    if (
      fields.hrMaxFormula !== undefined ||
      fields.loadModel !== undefined ||
      fields.sex !== undefined ||
      fields.birthDate !== undefined
    ) {
      await requestRecompute(tx, '-infinity');
    }
    return this.get(tx, response);
  }

  /**
   * Deletes the account (task 0.13b). Needs the body `{"confirmation": "DELETE"}`, else a bare `400 bad_request`. In
   * the request transaction it records the deletion, which makes the session check refuse every token of the account
   * from the commit on, and revokes the account's devices, so their clients get `401 device_revoked` and wipe local
   * data. The worker then purges the account (src/account-deletion/purge.ts). `202`, no body.
   *
   * Under the account lock, before the commit, the account is marked for deletion and banned at Supabase Auth (ADR-0010):
   * the record a restore of our database can't roll back. Without Auth the request fails with `503 auth_unavailable`
   * and changes nothing. If this transaction fails after the mark, the worker's Auth reconciliation completes the
   * deletion.
   */
  @Delete()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async delete(@RequestTx() tx: Transaction, @Req() request: IdentifiedRequest, @Body() body: unknown): Promise<void> {
    if (!AccountDeletion.safeParse(body).success) throw new ProblemException('bad_request');
    const userId = request.claims!.sub;
    const auth = this.auth;
    if (auth === undefined) throw new ProblemException('auth_unavailable');
    // The lock waits for an AI provider call in flight, which checked the account before this commit, and serialises
    // the Auth mark with the other writers of the user's Auth metadata.
    await lockAccountStatus(tx, 'exclusive');
    await markDeletionAtAuth(auth, userId, new Date()).catch(() => {
      throw new ProblemException('auth_unavailable');
    });
    // In the privacy event log once per user, however often this is retried.
    await recordPrivacyEvent(tx, { type: 'account_deletion', userId }, accountDeletionEventId(userId));
    // The worker may have recorded it from Auth meanwhile (src/account-deletion/auth-reconcile.ts).
    await tx.execute(
      sql`insert into app.account_deletions (user_id) values (app.current_user_id()) on conflict do nothing`,
    );
    await tx.execute(sql`update app.devices set revoked_at = now() where revoked_at is null`);
  }
}
