import { Body, Controller, Get, Header, Inject, Param, Put } from '@nestjs/common';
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

import { cancelPendingImports, IMPORT_BUCKET } from '../activity-import/activity-imports.controller.js';
import { STORAGE } from '../data-export/data-export.controller.js';
import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import type { Storage } from '../storage/storage.js';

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
  constructor(@Inject(STORAGE) private readonly storage: Storage | undefined) {}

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
  async update(@RequestTx() tx: Transaction, @Param('purpose') param: string, @Body() body: unknown): Promise<Consent> {
    const purpose = ConsentPurpose.safeParse(param);
    const parsed = ConsentUpdate.safeParse(body);
    if (!purpose.success || !parsed.success) throw new ProblemException('bad_request');
    const { granted, consentVersion, source } = parsed.data;
    if (granted && consentVersion !== consentVersions[purpose.data])
      throw new ProblemException('consent_version_outdated');
    // A grant withdraws only an active grant of another version; a withdrawal withdraws any.
    await tx.execute(
      sql`update app.consents set revoked_at = now(), revoked_source = ${source}
          where user_id = app.current_user_id() and purpose = ${purpose.data} and revoked_at is null
            ${granted ? sql`and consent_version <> ${consentVersion}` : sql``}`,
    );
    // Withdrawing the health-data consent cancels the file imports that haven't been parsed and removes their files.
    // A signed upload URL can't be revoked: a file that arrives later belongs to a failed import, and the worker's
    // cleanup removes it (ADR-0003 → File import). A failed removal is left to that cleanup too.
    if (!granted && purpose.data === 'health_data') {
      const files = await cancelPendingImports(tx);
      if (files.length > 0) await this.storage?.remove(IMPORT_BUCKET, files).catch(() => undefined);
    }
    if (granted)
      await tx.execute(
        sql`insert into app.consents (user_id, purpose, consent_version, granted_source)
            values (app.current_user_id(), ${purpose.data}, ${consentVersion}, ${source})
            on conflict (user_id, purpose) where revoked_at is null do nothing`,
      );
    return toConsent(purpose.data, (await activeConsents(tx)).get(purpose.data));
  }
}
