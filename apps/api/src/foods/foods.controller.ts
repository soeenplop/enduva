import { Controller, Get, Header, Inject, Param, Query, Req } from '@nestjs/common';
import {
  Barcode,
  type Food,
  FOOD_ATTRIBUTIONS,
  FoodQuery,
  FoodSearchQuery,
  type FoodSearchResult,
  FoodSource,
  normaliseBarcode,
} from '@enduva/contracts';
import type { Database, Transaction, VerifiedClaims } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

import { DATABASE } from '../db/database.js';
import { type IdentifiedRequest, OwnTransactions, withRequestUser } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { FOOD_CATALOG_DATABASE } from './catalog-database.js';
import { FOOD_DATASETS, findOffProduct, searchFoods, searchTermOf } from './datasets.js';
import { OFF_PRODUCTS, type OffProducts, OffRateLimitedError, OffUnavailableError } from './off-api.js';

import { foodPreferences, rankFoods } from './ranking.js';
import { barcodeDisplay } from './presentation.js';

const DEFAULT_LIMIT = 20;
/** A cached Open Food Facts product older than this is fetched again on lookup. */
const OFF_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

/** The locale of the names: the requested one, else the profile's, else English. */
const localeOf = (requested: string | undefined) =>
  sql`coalesce(${requested ?? null}::text, (select p.locale from app.profiles p where p.user_id = app.current_user_id()), 'en')`;

/** The names' locale for the dedicated catalog: the requested one, else the profile's, else English. */
async function catalogLocale(tx: Transaction, requested: string | undefined): Promise<SQL> {
  if (requested !== undefined) return sql`${requested}::text`;
  const { rows } = await tx.execute<{ locale: string }>(sql`select ${localeOf(undefined)} as locale`);
  return sql`${rows[0]!.locale}::text`;
}

/**
 * The food catalog (tasks 3.1, 3.2): search across the datasets and one food's details, which for Open Food Facts is
 * the barcode lookup. Catalog data is not personal.
 */
@Controller('foods')
export class FoodsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(FOOD_CATALOG_DATABASE) private readonly catalog: Database | undefined,
    @Inject(OFF_PRODUCTS) private readonly off: OffProducts,
  ) {}

  /** Own short transactions: with a dedicated catalog, no user database transaction is held across its query. */
  @Get()
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async search(@Req() request: IdentifiedRequest, @Query() query: unknown): Promise<FoodSearchResult> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsed = FoodSearchQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { q, locale, limit = DEFAULT_LIMIT } = parsed.data;
    const preferences = await withRequestUser(
      this.db,
      claims,
      async (tx) =>
        (
          await tx.execute<{ prefs: { country: string; retailers: string[] } }>(
            sql`select food_search as prefs from app.profiles where user_id=app.current_user_id()`,
          )
        ).rows[0]!.prefs,
    );
    const term = { ...searchTermOf(q), preferences };
    const candidates = await this.read(claims, locale, (tx, names) => searchFoods(tx, term, names));
    const items = await withRequestUser(this.db, claims, async (tx) =>
      rankFoods(candidates, term.text, await foodPreferences(tx), limit).map(({ score: _score, ...food }) => food),
    );
    const sources = [...new Set(items.map((item) => item.source))];
    return { items, attributions: sources.map((source) => FOOD_ATTRIBUTIONS[source]) };
  }

  /** Own short transactions: an OFF barcode lookup may wait for Open Food Facts, holding no connection meanwhile. */
  @Get(':source/:ref')
  @OwnTransactions()
  @Header('Cache-Control', 'no-store')
  async get(
    @Req() request: IdentifiedRequest,
    @Param('source') source: string,
    @Param('ref') ref: string,
    @Query() query: unknown,
  ): Promise<Food> {
    const { claims } = request;
    if (claims === undefined) throw new ProblemException('unauthorized');
    const parsedSource = FoodSource.safeParse(source);
    const parsed = FoodQuery.safeParse(query);
    if (!parsedSource.success || !parsed.success || ref.length > 64) throw new ProblemException('bad_request');
    const read = <T>(fn: (tx: Transaction, locale: SQL) => Promise<T>) => this.read(claims, parsed.data.locale, fn);
    if (parsedSource.data === 'off') return this.lookUpBarcode(ref, claims.sub, read);
    const food = await read((tx, locale) => FOOD_DATASETS[parsedSource.data].find(tx, ref, locale));
    if (food === undefined) throw new ProblemException('not_found');
    return food;
  }

  /**
   * Runs `fn` in a short transaction on the catalog: the dedicated catalog database if configured, else the user
   * database. The names' locale is `requested`, else the profile's. With the dedicated catalog a short user
   * transaction comes first for the session and account check (and the profile's locale), and ends before the
   * catalog query.
   */
  private async read<T>(
    claims: VerifiedClaims,
    requested: string | undefined,
    fn: (tx: Transaction, locale: SQL) => Promise<T>,
  ): Promise<T> {
    const catalog = this.catalog;
    if (catalog === undefined) return withRequestUser(this.db, claims, (tx) => fn(tx, localeOf(requested)));
    const locale = await withRequestUser(this.db, claims, (tx) => catalogLocale(tx, requested));
    return catalog.transaction((tx) => fn(tx, locale));
  }

  /**
   * An Open Food Facts product by barcode: from the catalog while fresh, else fetched from OFF and cached through
   * app.off_upsert_products(). If OFF can't be reached or the user's live reads are used up, a stale product is still
   * returned.
   */
  private async lookUpBarcode(
    ref: string,
    userId: string,
    read: <T>(fn: (tx: Transaction, locale: SQL) => Promise<T>) => Promise<T>,
  ): Promise<Food> {
    if (!Barcode.safeParse(ref).success) throw new ProblemException('bad_request');
    const barcode = normaliseBarcode(ref);
    const cached = await read((tx, locale) => findOffProduct(tx, barcode, locale));
    if (cached !== undefined && Date.now() - cached.syncedAt.getTime() < OFF_MAX_AGE_MS) return cached.food;
    let product: Record<string, unknown> | null;
    try {
      product = await this.off.fetch(barcode, userId);
    } catch (error) {
      if (!(error instanceof OffUnavailableError)) throw error;
      if (cached !== undefined) return cached.food;
      throw new ProblemException(error instanceof OffRateLimitedError ? 'rate_limited' : 'food_source_unavailable');
    }
    if (product === null) {
      if (cached !== undefined) return cached.food;
      throw new ProblemException('not_found');
    }
    // Stored under the barcode asked for; OFF may spell it differently (e.g. without the leading zeros).
    const stored = await read(async (tx, locale) => {
      await tx.execute(
        sql`select app.off_upsert_products(${JSON.stringify([{ ...product, code: barcode, display: barcodeDisplay(product) }])}::jsonb)`,
      );
      return findOffProduct(tx, barcode, locale);
    });
    // OFF knows the barcode but the product has no usable name: nothing to show.
    if (stored === undefined) throw new ProblemException('not_found');
    return stored.food;
  }
}
