import type { ConsentList } from '../consent/functions';

export type ConsentGate = 'loading' | 'granted' | 'denied' | 'error';

/**
 * Resolves the upload page's health-data consent gate. Only a successful consent read that explicitly shows
 * `health_data` granted enables uploads; loading and failed reads both keep controls disabled.
 */
export function resolveConsentGate(query: Readonly<{ data: ConsentList | undefined; isError: boolean }>): ConsentGate {
  if (query.isError) return 'error';
  if (Array.isArray(query.data)) {
    return query.data.some((c) => c.purpose === 'health_data' && c.granted) ? 'granted' : 'denied';
  }
  return 'loading';
}
