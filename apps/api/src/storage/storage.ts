// Supabase Storage through its REST API with the project's secret key: server side only. Every bucket is private and
// has no Storage policy, so no client role reaches an object (02-architecture → Authorisation). Every bucket keeps a
// user's objects under `<user_id>/`, which is how the data export and the account-deletion hook find them.

/** A Storage request failed. Carries the HTTP status only: never the key, the URL, a path or the body. */
export class StorageError extends Error {
  override readonly name = 'StorageError';

  constructor(readonly status: number) {
    super(`Supabase Storage request failed with status ${status}`);
  }
}

export interface Storage {
  /** IDs of every bucket. */
  listBuckets(): Promise<string[]>;
  /** Paths of every object under `prefix` (a folder, without a trailing slash), recursively. */
  listObjects(bucket: string, prefix: string): Promise<string[]>;
  /** Every object under `prefix` (a folder, without a trailing slash), recursively, with when it was last written. */
  listUnder(bucket: string, prefix: string): Promise<StoredObject[]>;
  /** Every object in the bucket, recursively, with when it was last written. */
  listAll(bucket: string): Promise<StoredObject[]>;
  /** The object's bytes, or undefined if it doesn't exist. */
  download(bucket: string, path: string, timeoutMs?: number): Promise<Uint8Array | undefined>;
  /** Streams the object, or undefined if it doesn't exist. */
  open(bucket: string, path: string): Promise<ReadableStream<Uint8Array> | undefined>;
  /**
   * Creates or replaces the object (with `upsert: false`, fails with `StorageError(409)` if it already exists).
   * `timeoutMs` bounds the request (30 s by default).
   */
  upload(
    bucket: string,
    path: string,
    body: Uint8Array,
    contentType: string,
    options?: { readonly upsert?: boolean; readonly timeoutMs?: number },
  ): Promise<void>;
  /** Deletes the objects; missing ones are ignored. */
  remove(bucket: string, paths: readonly string[]): Promise<void>;
  /**
   * A signed URL a client may `PUT` one object to, once and without replacing an existing one. Supabase lets it live
   * for 2 hours; the bucket's size limit applies. Server side only: the URL is a write capability for that path.
   */
  signUpload(bucket: string, path: string): Promise<string>;
}

export interface StoredObject {
  readonly path: string;
  readonly updatedAt: Date;
}

const TIMEOUT_MS = 30_000;
const PAGE = 1000;

const objectUrl = (bucket: string, path: string) =>
  `${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;

interface ListEntry {
  readonly name: string;
  /** null for a folder. */
  readonly id: string | null;
  readonly updated_at?: string | null;
  readonly created_at?: string | null;
}

/** A Storage client for the project at `supabaseUrl` (`https://<ref>.supabase.co`). The key is sent in headers only. */
export function supabaseStorage(supabaseUrl: string, secretKey: string): Storage {
  const base = `${supabaseUrl}/storage/v1`;
  const headers = { apikey: secretKey, authorization: `Bearer ${secretKey}` };

  async function request(
    path: string,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
    timeoutMs = TIMEOUT_MS,
  ): Promise<Response> {
    return fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...init.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async function ok(response: Response): Promise<Response> {
    if (response.ok) return response;
    if (!response.bodyUsed) await response.body?.cancel();
    throw new StorageError(response.status);
  }

  /** Storage answers an existing object on `x-upsert: false` with 409 or 400 and `"statusCode": "409"` / `"Duplicate"`. */
  async function duplicate(response: Response): Promise<boolean> {
    if (response.ok) return false;
    if (response.status === 409) {
      await response.body?.cancel();
      return true;
    }
    if (response.status !== 400) return false;
    const text = await response.text();
    try {
      const parsed = JSON.parse(text) as { statusCode?: unknown; error?: unknown };
      return parsed.statusCode === '409' || parsed.error === 'Duplicate';
    } catch {
      return false;
    }
  }

  /** Storage answers a missing object with 400 or 404 and `"statusCode": "404"` in the body. */
  async function missing(response: Response): Promise<boolean> {
    if (response.ok) return false;
    if (response.status === 404) {
      await response.body?.cancel();
      return true;
    }
    if (response.status !== 400) return false;
    const text = await response.text();
    try {
      return (JSON.parse(text) as { statusCode?: unknown }).statusCode === '404';
    } catch {
      return false;
    }
  }

  /** Every object under `prefix` (`''` for the whole bucket), recursively. */
  async function walk(bucket: string, prefix: string): Promise<StoredObject[]> {
    const objects: StoredObject[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const response = await ok(
        await request(`/object/list/${encodeURIComponent(bucket)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } }),
        }),
      );
      const entries = (await response.json()) as ListEntry[];
      for (const entry of entries) {
        const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
        if (entry.id === null) objects.push(...(await walk(bucket, path)));
        else objects.push({ path, updatedAt: new Date(entry.updated_at ?? entry.created_at ?? 0) });
      }
      if (entries.length < PAGE) return objects;
    }
  }

  async function get(bucket: string, path: string, timeoutMs?: number): Promise<Response | undefined> {
    const response = await request(`/object/authenticated/${objectUrl(bucket, path)}`, {}, timeoutMs);
    if (await missing(response)) return undefined;
    return ok(response);
  }

  return {
    async listBuckets() {
      const response = await ok(await request('/bucket'));
      return ((await response.json()) as { id: string }[]).map((bucket) => bucket.id);
    },
    listObjects: async (bucket, prefix) => (await walk(bucket, prefix)).map((object) => object.path),
    listUnder: walk,
    listAll: (bucket) => walk(bucket, ''),
    async download(bucket, path, timeoutMs) {
      const response = await get(bucket, path, timeoutMs);
      return response === undefined ? undefined : new Uint8Array(await response.arrayBuffer());
    },
    async open(bucket, path) {
      const response = await get(bucket, path);
      return response?.body ?? undefined;
    },
    async upload(bucket, path, body, contentType, options) {
      const upsert = options?.upsert !== false;
      const response = await request(
        `/object/${objectUrl(bucket, path)}`,
        { method: 'POST', headers: { 'content-type': contentType, 'x-upsert': upsert ? 'true' : 'false' }, body },
        options?.timeoutMs,
      );
      if (!upsert && (await duplicate(response))) throw new StorageError(409);
      await (await ok(response)).body?.cancel();
    },
    async remove(bucket, paths) {
      for (let start = 0; start < paths.length; start += PAGE) {
        const response = await request(`/object/${encodeURIComponent(bucket)}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prefixes: paths.slice(start, start + PAGE) }),
        });
        await (await ok(response)).body?.cancel();
      }
    },
    async signUpload(bucket, path) {
      const response = await ok(
        await request(`/object/upload/sign/${objectUrl(bucket, path)}`, {
          method: 'POST',
          headers: { 'x-upsert': 'false' },
        }),
      );
      const { url } = (await response.json()) as { url?: unknown };
      if (typeof url !== 'string' || !url.startsWith('/')) throw new StorageError(502);
      return `${base}${url}`;
    },
  };
}

/**
 * The account-deletion Storage hook (task 0.13b): deletes every object under `<userId>/` in every bucket, so a bucket
 * a later task adds is covered without changing this.
 */
export async function deleteUserObjects(storage: Storage, userId: string): Promise<void> {
  for (const bucket of await storage.listBuckets()) {
    const paths = await storage.listObjects(bucket, userId);
    if (paths.length > 0) await storage.remove(bucket, paths);
  }
}
