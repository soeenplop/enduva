import {
  type ActivityDuplicates,
  listActivityDuplicates,
  mergeActivities,
  type ActivityIndex,
  listActivities,
  type ListActivitiesParams,
  listActivityIndex,
  listPersonalRecords,
  type PersonalRecord,
} from '@enduva/api-client';
import { ActivitySport, MergeActivities } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { api } from '../api/client.server';
import { readClaims } from '../auth/claims';
import { sessionMiddleware } from '../auth/middleware';
import { dropSession } from '../auth/session.server';
import { callApi } from '../strength/api.server';
import { type ActivityRow, toRow } from './model';

// The activity list (`GET /v1/activities`, task 1.1) for the account the page was rendered for. Reading needs the
// health-data consent (Art. 9 GDPR); without it the page lists only the index (`GET /v1/activities/index`), so
// deleting an activity or revoking its share link stays possible. Like the consents, an answer is null when signed
// out and `account_changed` when this browser is signed in as another account now.

export interface ActivityPage {
  readonly items: ActivityRow[];
  readonly nextCursor: string | null;
}

const Filters = z.object({
  userId: z.uuid(),
  sport: ActivitySport.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
const PageInput = Filters.extend({ cursor: z.string().min(1).max(512).optional() });
const RangeInput = Filters.required({ from: true, to: true });

/** Items per list page; the API's default. */
const PAGE_SIZE = 50;
/** The range query reads in the API's largest pages, at most this many (10,000 activities), and fails beyond. */
const RANGE_PAGE_SIZE = 200;
const RANGE_MAX_PAGES = 50;

type Outcome<T> = T | 'account_changed' | null;

/** One API page, or null after a 401 (the session is dropped). Any other failure throws. */
async function fetchPage(
  accessToken: string,
  params: { [K in keyof ListActivitiesParams]?: ListActivitiesParams[K] | undefined },
): Promise<ActivityPage | null> {
  const query = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
  const res = await listActivities(query, api(accessToken));
  if (res.status === 200) return { items: res.data.items.map(toRow), nextCursor: res.data.nextCursor };
  if (res.status === 401) {
    await dropSession();
    return null;
  }
  console.error('GET /v1/activities failed', res.status);
  throw new Error('Activities unavailable');
}

/** One page of the list, newest first. */
export const getActivityPage = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PageInput>) => PageInput.parse(input))
  .handler(async ({ context, data: { userId, ...params } }): Promise<Outcome<ActivityPage>> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    return fetchPage(accessToken, { ...params, limit: PAGE_SIZE });
  });

/** Every activity that started in [`from`, `to`): the calendar month and the totals. */
export const getActivityRange = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RangeInput>) => RangeInput.parse(input))
  .handler(async ({ context, data: { userId, ...params } }): Promise<Outcome<ActivityRow[]>> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const items: ActivityRow[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < RANGE_MAX_PAGES; pages++) {
      const page = await fetchPage(accessToken, { ...params, limit: RANGE_PAGE_SIZE, cursor });
      if (page === null) return null;
      items.push(...page.items);
      if (page.nextCursor === null) return items;
      cursor = page.nextCursor;
    }
    // Totals from a partial range would look complete: a range this large fails instead (the page shows an error).
    throw new Error('Activity range too large');
  });

const IndexInput = z.object({ userId: z.uuid(), offset: z.int().min(0).max(100_000).optional() });

/** One page of the index (ids, start times, share links), newest first. Works without the health-data consent. */
export const getActivityIndexPage = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IndexInput>) => IndexInput.parse(input))
  .handler(({ context, data: { userId, offset } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/activities/index',
      (options) => listActivityIndex({ limit: PAGE_SIZE, ...(offset !== undefined && { offset }) }, options),
      200,
      (res) => res.data as ActivityIndex,
    ),
  );

const RecordsInput = z.object({ userId: z.uuid(), sport: ActivitySport.optional() });

/** Personal records across the user's live activities (`GET /v1/activities/records`). */
export const getPersonalRecords = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof RecordsInput>) => RecordsInput.parse(input))
  .handler(async ({ context, data: { userId, sport } }): Promise<Outcome<PersonalRecord[]>> => {
    if (context.session === null) return null;
    const { accessToken } = context.session;
    if (readClaims(accessToken)?.sub !== userId) return 'account_changed';
    const res = await listPersonalRecords(sport === undefined ? undefined : { sport }, api(accessToken));
    if (res.status === 200) return res.data.records;
    if (res.status === 401) {
      await dropSession();
      return null;
    }
    console.error('GET /v1/activities/records failed', res.status);
    throw new Error('Personal records unavailable');
  });

const DuplicateInput = z.object({ userId: z.uuid(), cursor: z.string().min(1).max(512).optional() });
export const getDuplicates = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof DuplicateInput>) => DuplicateInput.parse(input))
  .handler(({ context, data: { userId, cursor } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/activities/duplicates',
      (options) => listActivityDuplicates(cursor ? { cursor } : {}, options),
      200,
      (res) => res.data as ActivityDuplicates,
    ),
  );

const MergeInput = MergeActivities.extend({ userId: z.uuid() });
export const confirmMerge = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof MergeInput>) => MergeInput.parse(input))
  .handler(({ context, data: { userId, ...body } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/activities/duplicates',
      (options) => mergeActivities(body, options),
      204,
      () => true,
    ),
  );
