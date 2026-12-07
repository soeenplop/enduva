// The Open Food Facts product API (task 3.2): fetches one product by barcode for the lookup cache. OFF asks API users
// for a User-Agent naming the app and a contact, and allows 100 product reads per minute; we stay below that per API
// instance and remember unknown barcodes for a while, so repeated scans of one don't hit OFF again.

/** The product reader the barcode lookup uses; tests replace it (`OFF_PRODUCTS`). */
export interface OffProducts {
  /** The product's OFF JSON, or null if OFF doesn't know the barcode. Throws `OffUnavailableError` otherwise. */
  fetch(barcode: string): Promise<Record<string, unknown> | null>;
}

export const OFF_PRODUCTS = Symbol('enduva.off-products');

/** OFF can't be reached, answers with an error, or our own rate limit is reached. */
export class OffUnavailableError extends Error {}

const BASE_URL = 'https://world.openfoodfacts.org';
const USER_AGENT = 'Enduva/1.0 (https://enduva.de)';
const TIMEOUT_MS = 5000;
/** OFF's limit is 100 product reads per minute and IP; leave room for several API instances behind one IP. */
const READS_PER_MINUTE = 60;
const NOT_FOUND_TTL_MS = 60 * 60_000;
const NOT_FOUND_MAX = 10_000;
/** What app.off_normalise() reads. */
const FIELDS = [
  'code',
  'lang',
  'product_name',
  'product_name_de',
  'product_name_en',
  'brands',
  'quantity',
  'product_quantity_unit',
  'serving_quantity',
  'serving_quantity_unit',
  'nutriments',
  'no_nutrition_data',
  'completeness',
].join(',');

export class OffApi implements OffProducts {
  readonly #reads: number[] = [];
  readonly #notFound = new Map<string, number>();

  constructor(
    private readonly baseUrl = BASE_URL,
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(barcode: string): Promise<Record<string, unknown> | null> {
    const now = this.now();
    const unknownUntil = this.#notFound.get(barcode);
    if (unknownUntil !== undefined && unknownUntil > now) return null;
    this.#notFound.delete(barcode);
    while (this.#reads.length > 0 && this.#reads[0]! <= now - 60_000) this.#reads.shift();
    if (this.#reads.length >= READS_PER_MINUTE) throw new OffUnavailableError('rate limit');
    this.#reads.push(now);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/v2/product/${barcode}?fields=${FIELDS}`, {
        headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new OffUnavailableError('unreachable', { cause: error });
    }
    // OFF answers an unknown barcode with 404 and `status: 0`.
    const body = (await response.json().catch(() => undefined)) as { status?: unknown; product?: unknown } | undefined;
    if (response.status === 404 || (response.ok && body?.status === 0)) {
      if (this.#notFound.size >= NOT_FOUND_MAX) this.#notFound.clear();
      this.#notFound.set(barcode, now + NOT_FOUND_TTL_MS);
      return null;
    }
    if (!response.ok || typeof body?.product !== 'object' || body.product === null)
      throw new OffUnavailableError(`HTTP ${response.status}`);
    return body.product as Record<string, unknown>;
  }
}
