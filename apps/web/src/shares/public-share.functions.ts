import { getPublicActivityShare, type PublicActivityShare } from '@enduva/api-client';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { visitorHeaders } from '../api/visitor.server';
import { apiBaseUrl } from '../config.server';

const API_TIMEOUT_MS = 5_000;
const SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export type PublicShareOutcome =
  | { readonly status: 'ok'; readonly share: PublicActivityShare }
  | { readonly status: 'not_found' }
  | { readonly status: 'unavailable' };

const TokenInput = z.object({ token: z.string().min(1).max(256) });

/**
 * Fetches an allowlisted public activity share (`GET /v1/shares/{token}`) unauthenticated.
 * Never touches session cookies or user credentials so `/s/$token` never leaks authenticated user state.
 */
export const getPublicShare = createServerFn({ method: 'GET' })
  .validator((input: z.input<typeof TokenInput>) => TokenInput.parse(input))
  .handler(async ({ data: { token } }): Promise<PublicShareOutcome> => {
    if (!SHARE_TOKEN_PATTERN.test(token)) return { status: 'not_found' };
    try {
      const res = await getPublicActivityShare(token, {
        baseUrl: apiBaseUrl(),
        cache: 'no-store',
        // Never follow a redirect: it could carry the internal secret header to another origin.
        redirect: 'error',
        headers: visitorHeaders(),
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (res.status === 200) return { status: 'ok', share: res.data };
      if (res.status === 404) return { status: 'not_found' };
      console.error('GET /v1/shares/{token} failed', res.status, res.data.code);
    } catch (error) {
      console.error('GET /v1/shares/{token} failed', error);
    }
    return { status: 'unavailable' };
  });
