import {
  connectHevy,
  disconnectHevy,
  getHevyStatus,
  type HevyConnection,
  type HevyRoutineImport,
  type HevyStatus,
  importHevyRoutines,
} from '@enduva/api-client';
import { HevyConnect } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

export type HevyStatusOutcome = HevyStatus | 'account_changed' | null;

export type HevyConnectResult =
  | { ok: true; connection: HevyConnection }
  | { ok: false; error: 'invalid' | 'key_invalid' | 'unavailable' | 'signed_out' | 'account_changed' };

export type HevyDisconnectResult =
  | { ok: true }
  | { ok: false; error: 'unavailable' | 'signed_out' | 'account_changed' };

export type HevyRoutineImportResult =
  | { ok: true; summary: HevyRoutineImport }
  | {
      ok: false;
      error: 'not_connected' | 'too_many' | 'key_invalid' | 'unavailable' | 'signed_out' | 'account_changed';
    };

const UserScoped = z.object({ userId: z.uuid() });
const ConnectInput = z.object({ userId: z.uuid(), connect: HevyConnect });

/** The Hevy connection's status (`GET /v1/integrations/hevy`), for the account the page rendered for. */
export const getHevy = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<HevyStatusOutcome> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await getHevyStatus(api(accessToken));
    if (res.status === 200) return res.data;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/integrations/hevy failed', res.status);
    throw new Error('Hevy status unavailable');
  });

/**
 * Connects Hevy with the user's API key (`PUT /v1/integrations/hevy`). The key goes to the API only, never to a log;
 * the answer carries the webhook token, shown once.
 */
export const connectHevyAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof ConnectInput>) => input)
  .handler(async ({ context, data }): Promise<HevyConnectResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const input = ConnectInput.safeParse(data);
    if (!input.success) return { ok: false, error: 'invalid' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== input.data.userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await connectHevy(input.data.connect, api(accessToken));
      if (res.status === 200) return { ok: true, connection: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400)
        return { ok: false, error: res.data.code === 'hevy_key_invalid' ? 'key_invalid' : 'invalid' };
      console.error('PUT /v1/integrations/hevy failed', res.status, res.data.code);
    } catch {
      // The error may quote the request: no detail, the key must not reach a log.
      console.error('PUT /v1/integrations/hevy failed');
    }
    return { ok: false, error: 'unavailable' };
  });

/** Disconnects Hevy (`DELETE /v1/integrations/hevy`); imported workouts stay. */
export const disconnectHevyAccount = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<HevyDisconnectResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await disconnectHevy(api(accessToken));
      if (res.status === 204) return { ok: true };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      console.error('DELETE /v1/integrations/hevy failed', res.status);
    } catch (error) {
      console.error('DELETE /v1/integrations/hevy failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });

/** Imports the user's Hevy routines (`POST /v1/integrations/hevy/routines/import`) and returns the summary. */
export const importHevyRoutineList = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserScoped>) => UserScoped.parse(input))
  .handler(async ({ context, data: { userId } }): Promise<HevyRoutineImportResult> => {
    if (context.session === null) return { ok: false, error: 'signed_out' };
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return { ok: false, error: 'account_changed' };
    try {
      const res = await importHevyRoutines(api(accessToken));
      if (res.status === 200) return { ok: true, summary: res.data };
      if (res.status === 401) {
        await dropSession();
        return { ok: false, error: 'signed_out' };
      }
      if (res.status === 400) return { ok: false, error: 'key_invalid' };
      if (res.status === 409)
        return { ok: false, error: res.data.code === 'hevy_routine_limit' ? 'too_many' : 'not_connected' };
      console.error('POST /v1/integrations/hevy/routines/import failed', res.status);
    } catch (error) {
      console.error('POST /v1/integrations/hevy/routines/import failed', error);
    }
    return { ok: false, error: 'unavailable' };
  });
