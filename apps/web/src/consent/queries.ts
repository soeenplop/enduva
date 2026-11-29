import { queryOptions } from '@tanstack/react-query';
import { getConsents } from './functions';

export const consentsQuery = queryOptions({ queryKey: ['consents'], queryFn: () => getConsents() });
