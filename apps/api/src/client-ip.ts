// Client IP for throttling. Normally Express's `req.ip` (TRUST_PROXY decides whether X-Forwarded-For counts). The
// web server's SSR calls (public share page) reach the API over the internal network from one container, so they
// forward the visitor's IP in `x-enduva-client-ip`; it counts only together with the shared secret, so nobody on the
// internet can pick their own bucket.
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

import { DEFAULT_IPV6_SUBNET_PREFIX, normalizeIp, type ThrottlerGetTrackerFunction } from '@nestjs/throttler';
import type { Request } from 'express';

export const CLIENT_IP_HEADER = 'x-enduva-client-ip';
export const CLIENT_IP_SECRET_HEADER = 'x-enduva-internal-secret';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** The throttler's `getTracker`: the forwarded visitor IP from a caller that knows the secret, else `req.ip`. */
export function clientIpTracker(secret: string | undefined): ThrottlerGetTrackerFunction {
  const expected = secret === undefined ? undefined : digest(secret);
  return (request) => {
    const { ip, headers } = request as Request;
    const forwarded = headers[CLIENT_IP_HEADER];
    const given = headers[CLIENT_IP_SECRET_HEADER];
    const trusted =
      expected !== undefined &&
      typeof given === 'string' &&
      typeof forwarded === 'string' &&
      isIP(forwarded) !== 0 &&
      timingSafeEqual(digest(given), expected);
    return normalizeIp(trusted ? forwarded : (ip ?? ''), DEFAULT_IPV6_SUBNET_PREFIX);
  };
}
