import { createHash } from 'node:crypto';

// Deterministic ids for the diary entries of an AI meal recognition (task 3.8c): the same user's recognised item always
// maps to the same entry id, so writing it again (a retry after a lost answer or a reload) meets the entry written
// before instead of creating a second one.

/** Namespace of these ids (a random v4 UUID, fixed). */
const NAMESPACE = 'b6f1b0c2-3f4e-4d8a-9c1e-5a7d2e8f9b30';

/** An RFC 9562 version 5 UUID: SHA-1 of the namespace and the name. */
export function uuidV5(name: string, namespace: string): string {
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The ids of a recognised item's diary entry. The entry id is the same on every attempt of the same user (item ids are
 * stable within the recognition's current items; the refined items replace the first ones, so `refined` counts), so a
 * second write meets the first entry. The mutation id belongs to one attempt (`attempt`, chosen by the page): the page
 * reuses it only while the outcome is unknown (a lost answer), so the push answers the stored result; after a definite
 * answer it starts a new attempt, so a rejection isn't replayed once the cause is fixed.
 */
export function recognitionEntryIds(
  userId: string,
  recognitionId: string,
  refined: boolean,
  itemId: string,
  attempt: string,
) {
  const entityId = uuidV5(`${userId}:${recognitionId}:${refined ? 'refined' : 'first'}:${itemId}`, NAMESPACE);
  return { entityId, mutationId: uuidV5(`${attempt}:${entityId}`, NAMESPACE) };
}

/** What a push of a recognition's entries did: the items now in the diary, and why the others aren't. */
export interface SaveOutcome {
  readonly saved: readonly string[];
  readonly error: 'consent_required' | 'failed' | null;
}

/**
 * Reads the push results (one per item, in order). `applied` (also as a duplicate of an earlier delivery) and
 * `conflict` (the entry id exists: written before) both mean the entry is in the diary.
 */
export function saveOutcome(
  itemIds: readonly string[],
  results: readonly { readonly status: string; readonly reason?: string | null }[],
): SaveOutcome {
  const saved = itemIds.filter((_, index) => ['applied', 'conflict'].includes(results[index]?.status ?? ''));
  if (saved.length === itemIds.length) return { saved, error: null };
  const consent = results.some((result) => result.status === 'rejected' && result.reason === 'consent_required');
  return { saved, error: consent ? 'consent_required' : 'failed' };
}
