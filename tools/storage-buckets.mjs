// The Storage buckets of every Enduva environment, created through the Storage API (ADR-0010): the local stack by
// `pnpm --filter @enduva/db db:start`, the hosted project by tools/supabase-auth-bootstrap.mjs.
//
// Every bucket is private and has no Storage policy, so no client role can read or write it: only the server's secret
// key reaches it (02-architecture → Authorisation). Clients upload through short-lived signed URLs for one path. Each
// bucket keeps a user's objects under `<user_id>/`, which is how the export and the account deletion find them.

const MIB = 1024 * 1024;

/** A bucket without `fileSizeLimit` or `allowedMimeTypes` has no limit of its own. */
export const buckets = [
  // Data export ZIPs.
  { id: 'exports', fileSizeLimit: null, allowedMimeTypes: null },
  // Full activity streams, `<user_id>/<activity_id>.json.gz`.
  { id: 'activity-streams', fileSizeLimit: null, allowedMimeTypes: null },
  // Original import files, `<user_id>/<import_id>`, up to ACTIVITY_IMPORT_MAX_BYTES. No MIME allowlist: browsers send
  // FIT files with arbitrary types, so the worker sniffs the format from the content.
  { id: 'activity-files', fileSizeLimit: 16 * MIB, allowedMimeTypes: null },
  // Meal photos, `<user_id>/<recognition_id>`. Each is deleted right after its recognition call; the worker's hourly
  // sweep removes any photo older than 3 hours. Not backed up (06-deployment).
  { id: 'meal-photos', fileSizeLimit: 8 * MIB, allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] },
];

/** What differs between the project's buckets and the list above, one line per bucket; empty when they match. */
export async function bucketDifferences({ url, secretKey }, fetchImpl = fetch) {
  const existing = await listBuckets({ url, secretKey }, fetchImpl);
  return buckets.flatMap((bucket) => {
    const found = existing.find(({ id }) => id === bucket.id);
    if (found === undefined) return [{ id: bucket.id, problem: 'missing' }];
    return matches(bucket, found) ? [] : [{ id: bucket.id, problem: 'different settings' }];
  });
}

/** Creates the missing buckets and corrects the settings of the others. Never deletes one. Resolves to what changed. */
export async function ensureBuckets(project, fetchImpl = fetch) {
  const differences = await bucketDifferences(project, fetchImpl);
  for (const { id, problem } of differences) {
    const bucket = buckets.find((candidate) => candidate.id === id);
    const body = {
      public: false,
      file_size_limit: bucket.fileSizeLimit,
      allowed_mime_types: bucket.allowedMimeTypes,
    };
    if (problem === 'missing') await request(project, 'POST', 'bucket', { id, name: id, ...body }, fetchImpl);
    else await request(project, 'PUT', `bucket/${id}`, body, fetchImpl);
  }
  return differences;
}

async function listBuckets(project, fetchImpl) {
  const response = await request(project, 'GET', 'bucket', undefined, fetchImpl);
  return response.json();
}

async function request({ url, secretKey }, method, path, body, fetchImpl) {
  const response = await fetchImpl(`${url}/storage/v1/${path}`, {
    method,
    headers: { apikey: secretKey, authorization: `Bearer ${secretKey}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Storage ${method} ${path}: HTTP ${response.status}`);
  return response;
}

function matches(bucket, found) {
  return (
    found.public === false &&
    (found.file_size_limit ?? null) === bucket.fileSizeLimit &&
    JSON.stringify(found.allowed_mime_types ?? null) === JSON.stringify(bucket.allowedMimeTypes)
  );
}
