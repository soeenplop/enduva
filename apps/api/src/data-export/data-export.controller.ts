import { Readable } from 'node:stream';

import { Controller, Get, Header, HttpCode, Inject, Post, StreamableFile } from '@nestjs/common';
import type { DataExport } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import type { Storage } from '../storage/storage.js';
import { EXPORT_BUCKET, exportObjectPath } from './inventory.js';

/** Injection token of the server-side Storage client, or undefined if the API has no Storage credentials. */
export const STORAGE = Symbol('enduva.storage');

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

/** The user's latest export; a ready one past its expiry is `expired` even before the worker marks it. */
async function latest(tx: Transaction): Promise<DataExport> {
  const { rows } = await tx.execute<{
    status: Exclude<DataExport['status'], 'none'>;
    requested_at: string;
    expires_at: string | null;
    overdue: boolean;
  }>(
    sql`select status, requested_at, expires_at, expires_at <= now() as overdue
        from app.data_exports order by requested_at desc limit 1`,
  );
  const row = rows[0];
  if (row === undefined) return { status: 'none', requestedAt: null, expiresAt: null };
  const status = row.status === 'ready' && row.overdue ? 'expired' : row.status;
  return { status, requestedAt: iso(row.requested_at), expiresAt: iso(row.expires_at) };
}

/**
 * Data export (task 0.13c). Every handler runs in the request transaction, so RLS limits it to the token's user and
 * the session check runs first. The worker builds the ZIP (src/data-export/build.ts).
 */
@Controller('me/export')
export class DataExportController {
  constructor(@Inject(STORAGE) private readonly storage: Storage | undefined) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(@RequestTx() tx: Transaction): Promise<DataExport> {
    return latest(tx);
  }

  /** Requests an export. At most one is pending per user: while one is, this returns it instead (the rate limit). */
  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async request(@RequestTx() tx: Transaction): Promise<DataExport> {
    await tx.execute(
      sql`insert into app.data_exports (user_id) values (app.current_user_id())
          on conflict (user_id) where status = 'pending' do nothing`,
    );
    return latest(tx);
  }

  /**
   * Streams the latest ready, unexpired export from the private bucket: authorised on this request like every other
   * one, never a Supabase signed URL (02-architecture → Authorisation).
   */
  @Get('download')
  @Header('Cache-Control', 'no-store')
  async download(@RequestTx() tx: Transaction): Promise<StreamableFile> {
    const { rows } = await tx.execute<{ id: string; user_id: string; day: string }>(
      sql`select id, user_id, to_char(completed_at at time zone 'UTC', 'YYYY-MM-DD') as day from app.data_exports
          where status = 'ready' and expires_at > now() order by completed_at desc limit 1`,
    );
    const row = rows[0];
    if (row === undefined) throw new ProblemException('not_found');
    if (this.storage === undefined) throw new ProblemException('storage_unavailable');
    // Storage down, timing out or answering an error before the stream starts: the documented 503.
    const body = await this.storage.open(EXPORT_BUCKET, exportObjectPath(row.user_id, row.id)).catch(() => {
      throw new ProblemException('storage_unavailable');
    });
    if (body === undefined) throw new ProblemException('not_found');
    return new StreamableFile(Readable.fromWeb(body), {
      type: 'application/zip',
      disposition: `attachment; filename="enduva-export-${row.day}.zip"`,
    });
  }
}
