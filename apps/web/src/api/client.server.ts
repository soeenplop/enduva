import { apiBaseUrl } from '../config.server';

const API_TIMEOUT_MS = 5_000;

/** Request options for the API client: the user's token, no caching, a timeout. */
export const api = (accessToken: string) =>
  ({ baseUrl: apiBaseUrl(), accessToken, cache: 'no-store', signal: AbortSignal.timeout(API_TIMEOUT_MS) }) as const;
