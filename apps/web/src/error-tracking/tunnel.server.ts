// The browser SDK's tunnel (0.12e): content blockers block requests to errors.enduva.de, so the browser posts its
// envelopes to the same-origin `/relay` (src/routes/relay.ts) and the web server forwards them to GlitchTip. Only
// envelopes for the configured DSN are forwarded, so it is not an open proxy. Nothing of the request but its body
// passes on: no cookies, no auth, no client IP, so GlitchTip sees only this server's address. Bodies are never
// logged.

/** Largest envelope accepted. The SDK drops envelopes above 1 MB itself for most event types. */
export const MAX_ENVELOPE_BYTES = 1024 * 1024;

const FORWARD_TIMEOUT_MS = 5000;

/** Headers the SDK reads from the answer to back off when GlitchTip rate-limits it. */
const passedResponseHeaders = ['retry-after', 'x-sentry-rate-limits'];

interface Project {
  /** Protocol and host with port, e.g. `https://errors.enduva.de`. */
  origin: string;
  /** Path before the project ID, without a trailing slash (empty for a DSN at the host root). */
  pathPrefix: string;
  projectId: string;
  publicKey: string;
}

function parseDsn(dsn: string): Project | undefined {
  try {
    const url = new URL(dsn);
    const slash = url.pathname.lastIndexOf('/');
    const projectId = url.pathname.slice(slash + 1);
    if (projectId === '' || url.username === '') return undefined;
    return { origin: url.origin, pathPrefix: url.pathname.slice(0, slash), projectId, publicKey: url.username };
  } catch {
    return undefined;
  }
}

/** Reads the body up to `limit` bytes; undefined when it is larger. */
async function readCapped(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > limit) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body !== null) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        // Not awaited: on Node (srvx, `Readable.toWeb`) the cancel of an unfinished upload never settles, so awaiting
        // it, as a `for await` loop's early exit does, would hold back the 413 forever.
        reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** The project the envelope header (its first line, JSON) names in `dsn`, if any. */
function envelopeProject(body: Uint8Array): Project | undefined {
  const end = body.indexOf(0x0a);
  try {
    const header: unknown = JSON.parse(new TextDecoder().decode(end === -1 ? body : body.subarray(0, end)));
    const dsn = typeof header === 'object' && header !== null ? (header as { dsn?: unknown }).dsn : undefined;
    return typeof dsn === 'string' ? parseDsn(dsn) : undefined;
  } catch {
    return undefined;
  }
}

/** Handles a request to the tunnel. `dsn` is the configured DSN of the GlitchTip `web` project, if any. */
export async function tunnelEnvelope(request: Request, dsn: string | undefined): Promise<Response> {
  const project = dsn === undefined ? undefined : parseDsn(dsn);
  if (project === undefined) return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });

  const body = await readCapped(request, MAX_ENVELOPE_BYTES);
  if (body === undefined) return new Response(null, { status: 413 });
  const target = envelopeProject(body);
  if (target?.origin !== project.origin || target.projectId !== project.projectId) {
    return new Response(null, { status: 400 });
  }

  const url = `${project.origin}${project.pathPrefix}/api/${project.projectId}/envelope/?sentry_key=${project.publicKey}`;
  try {
    const upstream = await fetch(url, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-sentry-envelope' },
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      redirect: 'error',
    });
    await upstream.body?.cancel();
    const headers = new Headers();
    for (const name of passedResponseHeaders) {
      const value = upstream.headers.get(name);
      if (value !== null) headers.set(name, value);
    }
    return new Response(null, { status: upstream.status, headers });
  } catch (error) {
    return new Response(null, { status: error instanceof DOMException && error.name === 'TimeoutError' ? 504 : 502 });
  }
}
