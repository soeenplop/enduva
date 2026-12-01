import type { RequestHandler } from 'express';

/**
 * CORS for `POST /v1/contact` only: the landing page (a static site on its own origin) posts JSON there. A listed
 * origin gets the allow headers; a preflight is answered here, before routing. Other origins get no CORS headers, so
 * the browser blocks their requests. No credentials are allowed.
 */
export function contactCors(allowed: readonly string[]): RequestHandler {
  const origins = new Set(allowed);
  return (request, response, next) => {
    const { origin } = request.headers;
    response.vary('Origin');
    if (origin !== undefined && origins.has(origin)) response.setHeader('Access-Control-Allow-Origin', origin);
    if (request.method !== 'OPTIONS') return next();
    response.setHeader('Access-Control-Allow-Methods', 'POST');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    response.setHeader('Access-Control-Max-Age', '600');
    response.status(204).end();
  };
}
