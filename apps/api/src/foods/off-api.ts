// The Open Food Facts product API (task 3.2): fetches one product by barcode for the lookup cache. OFF asks API users
// for a User-Agent `AppName/Version (contact)` and allows 15 product reads per minute and IP. We stay within that and
// give each user a smaller share, and remember unknown barcodes for a while, so repeated scans of one don't hit OFF.
// The limits are per process: production runs one API replica. More replicas behind one IP would need a shared limit.

/** The product reader the barcode lookup uses; tests replace it (`OFF_PRODUCTS`). */
export interface OffProducts {
  /**
   * The product's OFF JSON, or null if OFF doesn't know the barcode, read on behalf of `userId`. Throws
   * `OffRateLimitedError` when the user's allowance is used up, `OffUnavailableError` otherwise.
   */
  fetch(barcode: string, userId: string): Promise<Record<string, unknown> | null>;
}

export const OFF_PRODUCTS = Symbol('enduva.off-products');

/** OFF can't be reached, answers with an error, or our own rate limit is reached. */
export class OffUnavailableError extends Error {}

/** The user has used up their allowance of live OFF reads; others can still read. */
export class OffRateLimitedError extends OffUnavailableError {}

const BASE_URL = 'https://world.openfoodfacts.org';
const USER_AGENT = 'Enduva/1.0 (https://enduva.de)';
const TIMEOUT_MS = 5000;
/** OFF's published limit: 15 product reads per minute and IP. */
const READS_PER_MINUTE = 15;
/** Live reads per user and minute, so one user can't use up the shared budget. */
const USER_READS_PER_MINUTE = 5;
const USERS_MAX = 10_000;
const NOT_FOUND_TTL_MS = 60 * 60_000;
const NOT_FOUND_MAX = 10_000;
/** What catalog.off_normalise() reads. */
const FIELDS = [
  'code',
  'lang',
  'countries_tags',
  'stores_tags',
  'stores',
  'generic_name',
  'generic_name_de',
  'generic_name_en',
  'images',
  'product_name',
  'product_name_de',
  'product_name_en',
  'brands',
  'quantity',
  'product_quantity',
  'product_quantity_unit',
  'serving_quantity',
  'serving_quantity_unit',
  'nutrition_data_per',
  'categories_tags',
  'nutriments',
  'no_nutrition_data',
  'completeness',
  'last_modified_t',
].join(',');

export class OffApi implements OffProducts {
  readonly #reads: number[] = [];
  readonly #userReads = new Map<string, number[]>();
  readonly #notFound = new Map<string, number>();

  constructor(
    private readonly baseUrl = BASE_URL,
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(barcode: string, userId: string): Promise<Record<string, unknown> | null> {
    const now = this.now();
    const unknownUntil = this.#notFound.get(barcode);
    if (unknownUntil !== undefined && unknownUntil > now) return null;
    this.#notFound.delete(barcode);
    const userReads = recent(this.#userReads.get(userId) ?? [], now);
    if (userReads.length >= USER_READS_PER_MINUTE) throw new OffRateLimitedError('user rate limit');
    const reads = recent(this.#reads, now);
    if (reads.length >= READS_PER_MINUTE) throw new OffUnavailableError('rate limit');
    reads.push(now);
    userReads.push(now);
    if (!this.#userReads.has(userId) && this.#userReads.size >= USERS_MAX) this.#userReads.clear();
    this.#userReads.set(userId, userReads);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/v2/product/${barcode}?fields=${FIELDS}`, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new OffUnavailableError('unreachable', { cause: error });
    }
    // OFF answers an unknown barcode with 404 and `status: 0`; any other 404 (an HTML error page) means unavailable.
    const body = (await response.json().catch(() => undefined)) as { status?: unknown; product?: unknown } | undefined;
    if ((response.status === 404 || response.ok) && body?.status === 0) {
      if (this.#notFound.size >= NOT_FOUND_MAX) this.#notFound.clear();
      this.#notFound.set(barcode, now + NOT_FOUND_TTL_MS);
      return null;
    }
    if (!response.ok || typeof body?.product !== 'object' || body.product === null)
      throw new OffUnavailableError(`HTTP ${response.status}`);
    return body.product as Record<string, unknown>;
  }
}

/** Drops the timestamps older than a minute, in place. */
function recent(reads: number[], now: number): number[] {
  while (reads.length > 0 && reads[0]! <= now - 60_000) reads.shift();
  return reads;
}
