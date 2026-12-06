import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import {
  type Food,
  FOOD_ATTRIBUTIONS,
  FoodQuery,
  FoodSearchQuery,
  type FoodSearchResult,
  FoodSource,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { FOOD_DATASETS, searchFoods } from './datasets.js';

const DEFAULT_LIMIT = 20;
const MAX_WORDS = 8;

/** The locale of the names: the requested one, else the profile's, else English. */
const localeOf = (requested: string | undefined) =>
  sql`coalesce(${requested ?? null}::text, (select p.locale from app.profiles p where p.user_id = app.current_user_id()), 'en')`;

/** The food catalog (task 3.1): search across the datasets and one food's details. Catalog data is not personal. */
@Controller('foods')
export class FoodsController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async search(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<FoodSearchResult> {
    const parsed = FoodSearchQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { q, locale, limit = DEFAULT_LIMIT } = parsed.data;
    const text = q.toLowerCase().replace(/\s+/g, ' ');
    const words = [...new Set(text.split(' '))].slice(0, MAX_WORDS);
    const items = await searchFoods(tx, { text, words }, localeOf(locale), limit);
    const sources = [...new Set(items.map((item) => item.source))];
    return { items, attributions: sources.map((source) => FOOD_ATTRIBUTIONS[source]) };
  }

  @Get(':source/:ref')
  @Header('Cache-Control', 'no-store')
  async get(
    @RequestTx() tx: Transaction,
    @Param('source') source: string,
    @Param('ref') ref: string,
    @Query() query: unknown,
  ): Promise<Food> {
    const parsedSource = FoodSource.safeParse(source);
    const parsed = FoodQuery.safeParse(query);
    if (!parsedSource.success || !parsed.success || ref.length > 64) throw new ProblemException('bad_request');
    const food = await FOOD_DATASETS[parsedSource.data].find(tx, ref, localeOf(parsed.data.locale));
    if (food === undefined) throw new ProblemException('not_found');
    return food;
  }
}
