// A stand-in for Apple's token and revoke endpoints (appleid.apple.com/auth/token, /auth/revoke) on loopback, for the
// Sign in with Apple tests. It checks each client secret like Apple would (ES256 with the test key, `iss` team, `sub`
// client ID, `aud` Apple) and records every call.
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { decodeProtectedHeader, jwtVerify, UnsecuredJWT } from 'jose';

export const TEAM_ID = 'TEAM123456';
export const KEY_ID = 'KEY1234567';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
/** The test key as Dokploy holds it: base64 of the PEM. */
export const P8_BASE64 = Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64');
export const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

export interface AppleCall {
  readonly path: string;
  readonly clientId: string;
  readonly fields: Record<string, string>;
}

export interface AppleStub {
  readonly url: string;
  readonly calls: AppleCall[];
  /** What `/auth/token` answers next: a subject (success) or an OAuth error code with its status. */
  next: { sub: string } | { error: string; status: number };
  /** Status of `/auth/revoke`. */
  revokeStatus: number;
  /** `/auth/token` answers only once this settles (a slow Apple). */
  hold: Promise<void>;
  close: () => Promise<void>;
}

const idToken = (sub: string) => new UnsecuredJWT({ sub }).setIssuer('https://appleid.apple.com').encode();

export async function startAppleStub(): Promise<AppleStub> {
  let server!: Server;
  const stub: AppleStub = {
    url: '',
    calls: [],
    next: { sub: 'apple-sub' },
    revokeStatus: 200,
    hold: Promise.resolve(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString('utf8')));
    req.on('end', () => {
      void (async () => {
        const fields = Object.fromEntries(new URLSearchParams(raw));
        const clientId = fields['client_id'] ?? '';
        const send = (status: number, body: object) =>
          res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
        try {
          const secret = fields['client_secret'] ?? '';
          if (decodeProtectedHeader(secret).kid !== KEY_ID) throw new Error('kid');
          await jwtVerify(secret, publicKey, {
            issuer: TEAM_ID,
            subject: clientId,
            audience: 'https://appleid.apple.com',
          });
        } catch {
          return send(400, { error: 'invalid_client' });
        }
        stub.calls.push({ path: req.url ?? '', clientId, fields });
        if (req.url === '/auth/revoke')
          return stub.revokeStatus === 200 ? send(200, {}) : send(stub.revokeStatus, { error: 'server_error' });
        await stub.hold;
        const next = stub.next;
        if ('error' in next) return send(next.status, { error: next.error });
        return send(200, {
          access_token: 'access',
          token_type: 'Bearer',
          expires_in: 3600,
          ...(fields['grant_type'] === 'authorization_code' ? { refresh_token: `refresh-for-${fields['code']}` } : {}),
          id_token: idToken(next.sub),
        });
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(stub, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}
