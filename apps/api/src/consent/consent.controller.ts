import { Body, Controller, Get, Header, Inject, Param, Put, Req } from '@nestjs/common';
import {
  type Consent,
  type ConsentList,
  ConsentPurpose,
  consentPurposes,
  ConsentUpdate,
  consentVersions,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { type IdentifiedRequest, RequestTx } from '../db/request-transaction.js';
import type { PrivacyLog } from '../privacy-log/log.js';
import { PRIVACY_LOG, recordPrivacyEvent } from '../privacy-log/privacy-log.module.js';
import { ProblemException } from '../problem/problem.js';

type ActiveRow = {
  purpose: ConsentPurpose;
  consent_version: string;
  granted_at: string;
};

async function activeConsents(tx: Transaction): Promise<Map<ConsentPurpose, ActiveRow>> {
  const { rows } = await tx.execute<ActiveRow>(
    sql`select purpose, consent_version, to_json(granted_at) #>> '{}' as granted_at from app.consents
        where user_id = app.current_user_id() and revoked_at is null`,
  );
  return new Map(rows.map((row) => [row.purpose, row]));
}

function toConsent(purpose: ConsentPurpose, row: ActiveRow | undefined): Consent {
  return {
    purpose,
    granted: row !== undefined,
    consentVersion: row?.consent_version ?? null,
    grantedAt: row === undefined ? null : new Date(row.granted_at).toISOString(),
    currentVersion: consentVersions[purpose],
  };
}

/**
 * Consent records (task 0.13a): one row per grant, withdrawn by stamping `revoked_at` (02-architecture → AI). Each
 * purpose is granted and withdrawn on its own.
 */
@Controller('me/consents')
export class ConsentController {
  constructor(@Inject(PRIVACY_LOG) private readonly privacyLog: PrivacyLog | undefined) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction): Promise<ConsentList> {
    const active = await activeConsents(tx);
    return { consents: consentPurposes.map((purpose) => toConsent(purpose, active.get(purpose))) };
  }

  /**
   * Grants or withdraws one purpose; idempotent. A grant must name the current text version (else `409
   * consent_version_outdated`); granting the current version over an older active grant withdraws the old one.
   */
  @Put(':purpose')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Req() request: IdentifiedRequest,
    @Param('purpose') param: string,
    @Body() body: unknown,
  ): Promise<Consent> {
    const purpose = ConsentPurpose.safeParse(param);
    const parsed = ConsentUpdate.safeParse(body);
    if (!purpose.success || !parsed.success) throw new ProblemException('bad_request');
    const { granted, consentVersion, source } = parsed.data;
    if (granted && consentVersion !== consentVersions[purpose.data])
      throw new ProblemException('consent_version_outdated');
    const userId = request.claims!.sub;
    // Changes of one user's purpose run one at a time from before the log write until the commit, so the log's order
    // is the order in which they took effect (replay applies the last one). Also without any consent row yet.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`consent:${userId}:${purpose.data}`}, 0))`);
    // Durable in the privacy event log before the consent changes, so a restore can't undo the user's choice. Also
    // when nothing changes: replay sets the latest choice per purpose, and an extra identical event is harmless.
    await recordPrivacyEvent(this.privacyLog, tx, {
      type: 'consent_change',
      userId,
      purpose: purpose.data,
      granted,
      consentVersion: consentVersion ?? null,
      source,
    });
    // A grant withdraws only an active grant of another version; a withdrawal withdraws any.
    await tx.execute(
      sql`update app.consents set revoked_at = now(), revoked_source = ${source}
          where user_id = app.current_user_id() and purpose = ${purpose.data} and revoked_at is null
            ${granted ? sql`and consent_version <> ${consentVersion}` : sql``}`,
    );
    if (granted)
      await tx.execute(
        sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
            values (app.current_user_id(), ${purpose.data}, ${consentVersion}, ${source})
            on conflict (user_id, purpose) where revoked_at is null do nothing`,
      );
    return toConsent(purpose.data, (await activeConsents(tx)).get(purpose.data));
  }
}
