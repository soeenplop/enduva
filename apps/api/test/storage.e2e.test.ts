// The Storage client and the account-deletion Storage hook (src/storage) against the LOCAL Supabase stack's Storage.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deleteUserObjects, type Storage, supabaseStorage } from '../src/storage/storage.js';
import { localAuth, newUser, removeTestUser } from './local-supabase.js';

const auth = localAuth();
if (auth === undefined) console.warn('[skipped] local Supabase is not running: Storage e2e tests need `db:start`');

const USER = '0000000a-0000-4000-8000-00000000000a';
const OTHER = '0000000b-0000-4000-8000-00000000000b';

describe.skipIf(auth === undefined)('Storage (e2e, local Supabase)', () => {
  const projectUrl = () => auth!.issuer.replace(/\/auth\/v1$/, '');
  const adminHeaders = () => ({
    apikey: auth!.secretKey,
    authorization: `Bearer ${auth!.secretKey}`,
    'content-type': 'application/json',
  });
  const buckets = [`e2e-storage-${Date.now()}-1`, `e2e-storage-${Date.now()}-2`];
  let storage: Storage;

  beforeAll(async () => {
    if (auth === undefined) return;
    storage = supabaseStorage(projectUrl(), auth.secretKey);
    for (const id of buckets) {
      const response = await fetch(`${projectUrl()}/storage/v1/bucket`, {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ id, name: id, public: false }),
      });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
  });

  afterAll(async () => {
    if (auth === undefined) return;
    for (const id of buckets) {
      for (const owner of [USER, OTHER]) await storage.remove(id, await storage.listObjects(id, owner));
      await (
        await fetch(`${projectUrl()}/storage/v1/bucket/${id}`, { method: 'DELETE', headers: adminHeaders() })
      ).body?.cancel();
    }
  });

  it('uploads, lists recursively, downloads and streams objects', async () => {
    const [bucket] = buckets as [string, string];
    await storage.upload(bucket, `${USER}/a.txt`, new TextEncoder().encode('hi'), 'text/plain');
    await storage.upload(bucket, `${USER}/sub dir/b (1).bin`, new Uint8Array([1, 2, 3]), 'application/octet-stream');
    expect(await storage.listBuckets()).toEqual(expect.arrayContaining(buckets));
    expect((await storage.listObjects(bucket, USER)).sort()).toEqual([`${USER}/a.txt`, `${USER}/sub dir/b (1).bin`]);
    expect(new TextDecoder().decode(await storage.download(bucket, `${USER}/a.txt`))).toBe('hi');
    const stream = await storage.open(bucket, `${USER}/sub dir/b (1).bin`);
    expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(await storage.download(bucket, `${USER}/missing.txt`)).toBeUndefined();
    expect(await storage.open(bucket, `${USER}/missing.txt`)).toBeUndefined();
    expect(await storage.listObjects(bucket, 'nobody')).toEqual([]);
  });

  it('deletes every object of the user in every bucket and leaves another user alone', async () => {
    for (const bucket of buckets) {
      await storage.upload(bucket, `${USER}/x/y.txt`, new TextEncoder().encode('mine'), 'text/plain');
      await storage.upload(bucket, `${OTHER}/z.txt`, new TextEncoder().encode('theirs'), 'text/plain');
    }
    await deleteUserObjects(storage, USER);
    for (const bucket of buckets) {
      expect(await storage.listObjects(bucket, USER)).toEqual([]);
      expect(await storage.listObjects(bucket, OTHER)).toEqual([`${OTHER}/z.txt`]);
    }
  });

  it('refuses a user token, even for the user’s own folder: buckets are private and have no Storage policy', async () => {
    const session = await newUser(auth!);
    try {
      const headers = { apikey: auth!.publishableKey, authorization: `Bearer ${session.accessToken}` };
      for (const bucket of ['exports', ...buckets]) {
        await storage.upload(bucket, `${session.userId}/secret.txt`, new TextEncoder().encode('no'), 'text/plain');
        const read = await fetch(
          `${projectUrl()}/storage/v1/object/authenticated/${bucket}/${session.userId}/secret.txt`,
          {
            headers,
          },
        );
        expect(read.ok, bucket).toBe(false);
        await read.body?.cancel();
        const list = await fetch(`${projectUrl()}/storage/v1/object/list/${bucket}`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ prefix: session.userId }),
        });
        expect(list.ok ? await list.json() : [], bucket).toEqual([]);
        await deleteUserObjects(storage, session.userId);
      }
    } finally {
      await removeTestUser(auth!, session.userId);
    }
  });
});
