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
  /** The object's bytes, or undefined if it doesn't exist. */
  download(bucket: string, path: string): Promise<Uint8Array | undefined>;
  /** Streams the object, or undefined if it doesn't exist. */
  open(bucket: string, path: string): Promise<ReadableStream<Uint8Array> | undefined>;
  /** Creates or replaces the object. */
  upload(bucket: string, path: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Deletes the objects; missing ones are ignored. */
  remove(bucket: string, paths: readonly string[]): Promise<void>;
}

const TIMEOUT_MS = 30_000;
const PAGE = 1000;

const objectUrl = (bucket: string, path: string) =>
  `${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;

interface ListEntry {
  readonly name: string;
  /** null for a folder. */
  readonly id: string | null;
}

/** A Storage client for the project at `supabaseUrl` (`https://<ref>.supabase.co`). The key is sent in headers only. */
export function supabaseStorage(supabaseUrl: string, secretKey: string): Storage {
  const base = `${supabaseUrl}/storage/v1`;
  const headers = { apikey: secretKey, authorization: `Bearer ${secretKey}` };

  async function request(
    path: string,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<Response> {
    return fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...init.headers },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  async function ok(response: Response): Promise<Response> {
    if (response.ok) return response;
    await response.body?.cancel();
    throw new StorageError(response.status);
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

  async function list(bucket: string, prefix: string): Promise<string[]> {
    const paths: string[] = [];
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
        const path = `${prefix}/${entry.name}`;
        if (entry.id === null) paths.push(...(await list(bucket, path)));
        else paths.push(path);
      }
      if (entries.length < PAGE) return paths;
    }
  }

  async function get(bucket: string, path: string): Promise<Response | undefined> {
    const response = await request(`/object/authenticated/${objectUrl(bucket, path)}`);
    if (await missing(response)) return undefined;
    return ok(response);
  }

  return {
    async listBuckets() {
      const response = await ok(await request('/bucket'));
      return ((await response.json()) as { id: string }[]).map((bucket) => bucket.id);
    },
    listObjects: list,
    async download(bucket, path) {
      const response = await get(bucket, path);
      return response === undefined ? undefined : new Uint8Array(await response.arrayBuffer());
    },
    async open(bucket, path) {
      const response = await get(bucket, path);
      return response?.body ?? undefined;
    },
    async upload(bucket, path, body, contentType) {
      const response = await request(`/object/${objectUrl(bucket, path)}`, {
        method: 'POST',
        headers: { 'content-type': contentType, 'x-upsert': 'true' },
        body,
      });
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
