import { getVo2maxTrend, type Vo2maxTrend } from '@enduva/api-client';
import { queryOptions } from '@tanstack/react-query';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';

const Input = z.object({ userId: z.uuid(), from: z.iso.date(), to: z.iso.date() });

/**
 * `GET /v1/vo2max` for the range. Like the training load: null when signed out (the session is dropped),
 * `account_changed` when this browser is signed in as another account now. Unlike it, reading needs the health-data
 * consent, so `consent_required` is an answer too; other failures throw.
 */
export const getVo2max = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof Input>) => Input.parse(input))
  .handler(
    async ({
      context,
      data: { userId, from, to },
    }): Promise<Vo2maxTrend | 'consent_required' | 'account_changed' | null> => {
      if (context.session === null) return null;
      const { accessToken } = context.session;
      if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
      const res = await getVo2maxTrend({ from, to }, api(accessToken));
      if (res.status === 200) return res.data;
      if (res.status === 401) {
        await dropSession();
        return null;
      }
      if (res.status === 403 && res.data.code === 'consent_required') return 'consent_required';
      console.error('GET /v1/vo2max failed', res.status);
      throw new Error('VO2max unavailable');
    },
  );

export const vo2maxQuery = (userId: string, range: { from: string; to: string }) =>
  queryOptions({
    queryKey: ['vo2max', userId, range.from, range.to],
    queryFn: () => getVo2max({ data: { userId, ...range } }),
  });
