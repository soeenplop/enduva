import { queryOptions, useQuery } from '@tanstack/react-query';
import { getProfile } from './functions';

export const profileQuery = queryOptions({
  queryKey: ['profile'],
  queryFn: () => getProfile(),
});

export function usePreferences(userId: string) {
  const { data } = useQuery({ ...profileQuery, staleTime: 30000 });
  return data?.me.id === userId ? data.me.preferences : undefined;
}
