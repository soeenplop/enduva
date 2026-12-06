import { getRequestHeader, getRequestIP } from '@tanstack/react-start/server';
import { internalClientIpSecret } from '../config.server';

/**
 * The visitor's IP and the shared secret for a server-to-server API call, so the API throttles each visitor separately
 * instead of this server. The last `X-Forwarded-For` entry is the peer Traefik saw (it drops forwarded headers from
 * untrusted clients); without one, the socket peer. Only for requests that never follow a redirect (`redirect:
 * 'error'`): a redirect could carry the secret to another origin.
 */
export function visitorHeaders(): Record<string, string> {
  const secret = internalClientIpSecret();
  if (secret === undefined) return {};
  const forwarded = getRequestHeader('x-forwarded-for')?.split(',').at(-1)?.trim();
  const ip = forwarded !== undefined && forwarded !== '' ? forwarded : getRequestIP();
  return ip === undefined ? {} : { 'x-enduva-client-ip': ip, 'x-enduva-internal-secret': secret };
}
