import { queryOptions } from '@tanstack/react-query';
import { getConsents } from './functions';

/** Keyed by account: a late answer for one account never lands in another account's list. */
export const consentsQuery = (userId: string) =>
  queryOptions({ queryKey: ['consents', userId], queryFn: () => getConsents({ data: { userId } }) });
