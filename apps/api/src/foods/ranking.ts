import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import { hasActiveConsent } from '../consent/consent.js';

type Hit = { source: string; ref: string; name: string; score: number };

/** Read only identifiers in the user's RLS context. Never send diary data to the catalog. */
export async function foodPreferences(tx: Transaction) {
  const weights = new Map<string, number>();
  if (!(await hasActiveConsent(tx, 'health_data'))) return weights;
  const { rows } = await tx.execute<{ source: string; ref: string; favourite: boolean }>(sql`
    (select food_source as source, food_ref as ref, true as favourite from app.favourite_foods
     where deleted_at is null and food_source in ('off','bls'))
    union all
    (select food_source, food_ref, false from app.diary_entries
     where deleted_at is null and food_source in ('off','bls') and date >= current_date - 30 and date <= current_date
     order by date desc, created_at desc, id desc limit 50)`);
  for (const row of rows) {
    const key = row.source + ':' + row.ref;
    weights.set(key, Math.max(weights.get(key) ?? 0, row.favourite ? 0.75 : 0.4));
  }
  return weights;
}

/** Preserve catalog order on ties. A personal boost cannot displace an exact name. */
export function rankFoods<T extends Hit>(hits: T[], text: string, weights: ReadonlyMap<string, number>, limit: number) {
  if (!hits.some((hit) => weights.has(hit.source + ':' + hit.ref))) return hits.slice(0, limit);
  const score = (hit: T) => Number(hit.score) + (weights.get(hit.source + ':' + hit.ref) ?? 0);
  const exact = (hit: T) => Number(hit.name.trim().toLowerCase().replace(/\s+/g, ' ') === text);
  return hits.toSorted((a, b) => exact(b) - exact(a) || score(b) - score(a)).slice(0, limit);
}
