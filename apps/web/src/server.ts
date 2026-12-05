import handler from '@tanstack/react-start/server-entry';
import { glitchtipDsn } from './config.server';
import { initServerErrorTracking } from './error-tracking/server';
import { paraglideMiddleware } from './paraglide/server.js';

// Server functions report their unexpected errors where they surface: `serverErrors` and `guarded` (src/auth).
initServerErrorTracking(glitchtipDsn());

// Resolves the locale for this request (cookie, then `Accept-Language`, then `en`) and keeps it in
// request-scoped storage, so concurrent requests never see each other's locale.
//
// Pages and server functions can carry a user's data or a session cookie, so no shared cache may keep them.
const PUBLIC_SHARE_PATH = /^\/s(?:\/|$)/;

export default {
  async fetch(req: Request): Promise<Response> {
    const res = await paraglideMiddleware(req, () => handler.fetch(req));
    // Public share pages (200 and 404 alike) must never be cached, indexed, or leak their token in Referer headers.
    if (PUBLIC_SHARE_PATH.test(new URL(req.url).pathname)) {
      res.headers.set('cache-control', 'no-store');
      res.headers.set('pragma', 'no-cache');
      res.headers.set('referrer-policy', 'no-referrer');
      res.headers.set('x-robots-tag', 'noindex, nofollow');
    } else if (!res.headers.has('cache-control')) {
      res.headers.set('cache-control', 'private, no-store');
    }
    return res;
  },
};
