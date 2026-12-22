import { getWeeklySummary as getSummary, type WeeklySummary } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// The weekly summary (task 4.7): `GET /v1/summaries/weekly`, computed by the API from health data, so it answers
// `consent_required` without the consent.

const Input = z.object({ userId: z.uuid(), week: z.iso.date().optional() });

/** The summary of the week holding `week`, or of the last complete week. */
export const getWeeklySummary = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof Input>) => Input.parse(input))
  .handler(async ({ context, data: { userId, week } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/summaries/weekly',
      (o) => getSummary(week === undefined ? undefined : { week }, o),
      200,
      (res) => res.data as WeeklySummary,
    ),
  );
