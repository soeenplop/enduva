import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import {
  type CustomFood,
  type CustomFoodList,
  type DiaryDay,
  type DiaryEntry,
  type DiaryNutrients,
  type DiaryRecentList,
  type DiaryTotals,
  DiaryRecentsQuery,
  type FavouriteFood,
  type FavouriteFoodList,
  type WaterEntry,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import * as z from 'zod';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { crudController, itemController } from '../strength/routines.controller.js';
import { resource } from '../strength/synced-resource.js';
import { healthDataVisible, type SyncEntity, type SyncRow } from '../sync/entity.js';
import { customFoodEntity, diaryEntryEntity, favouriteFoodEntity, waterEntryEntity } from './entities.js';

// REST view of the nutrition diary (task 3.3) for the web. Devices write through the sync push (ADR-0004); writes
// here have the same semantics. Reading diary and water entries needs the health-data consent, as their sync does;
// deletes work without it.

const DEFAULT_RECENTS = 20;
const NUTRIENT_FIELDS = [
  'energyKcal',
  'energyKj',
  'protein',
  'fat',
  'saturatedFat',
  'carbohydrate',
  'sugar',
  'fibre',
  'salt',
  'water',
  'alcohol',
] as const satisfies readonly (keyof DiaryNutrients)[];

/** Diary data is health data: hidden while the user has no active `health_data` consent (task 0.13a). */
async function requireHealthData(tx: Transaction): Promise<void> {
  if (!(await healthDataVisible(tx))) throw new ProblemException('consent_required');
}

/** Sum of the snapshots, per field; null where no entry has a value. */
function totals(entries: readonly DiaryEntry[]): DiaryTotals {
  const sum = (field: keyof DiaryNutrients) =>
    entries.reduce<number | null>((total, e) => {
      const value = e.nutrients[field];
      return value === null || value === undefined ? total : (total ?? 0) + value;
    }, null);
  return Object.fromEntries(NUTRIENT_FIELDS.map((field) => [field, sum(field)])) as DiaryTotals;
}

@Controller('custom-foods')
export class CustomFoodsController extends crudController<CustomFood, CustomFoodList>(
  customFoodEntity,
  sql`lower(t.name)`,
) {}

@Controller('favourite-foods')
export class FavouriteFoodsController extends crudController<FavouriteFood, FavouriteFoodList>(
  favouriteFoodEntity,
  sql`lower(t.name)`,
) {}

/**
 * Diary entries as these endpoints write them: without the dish link (task 3.9), which only the dish operations
 * (`/v1/dishes/{id}/portions` and `/rest`, under the dish's lock and remainder check) and the sync push set. A replace
 * keeps an entry's link as stored, so a dish portion can still move to another meal; reads return it.
 */
const diaryEntryWrites: SyncEntity = {
  ...diaryEntryEntity,
  columns: Object.fromEntries(
    Object.entries(diaryEntryEntity.columns).filter(([field]) => field !== 'dishId' && field !== 'dishFraction'),
  ),
};

const presentEntry = (_tx: Transaction, row: SyncRow): Promise<DiaryEntry> =>
  Promise.resolve(resource<DiaryEntry>(diaryEntryEntity, row));

@Controller('diary/entries')
export class DiaryEntriesController extends itemController<DiaryEntry>(diaryEntryWrites, presentEntry) {
  /** `400 bad_request` for a dish link: a portion of a dish is logged through the dish. */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  override async create(
    @RequestTx() tx: Transaction,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<DiaryEntry> {
    const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    if ((fields.dishId ?? null) !== null || (fields.dishFraction ?? null) !== null)
      throw new ProblemException('bad_request');
    return super.create(tx, body, res);
  }
}

@Controller('diary/water')
export class WaterEntriesController extends itemController<WaterEntry>(waterEntryEntity) {}

@Controller('diary')
export class DiaryController {
  /** One day: its entries and water, with totals. */
  @Get('days/:date')
  @Header('Cache-Control', 'no-store')
  async day(@RequestTx() tx: Transaction, @Param('date') date: string): Promise<DiaryDay> {
    if (!z.iso.date().safeParse(date).success) throw new ProblemException('bad_request');
    await requireHealthData(tx);
    const { rows: entryRows } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.diary_entries t where t.date = ${date} and t.deleted_at is null
          order by array_position(array['breakfast', 'lunch', 'dinner', 'snack'], t.meal), t.created_at, t.id`,
    );
    const { rows: waterRows } = await tx.execute<{ row: SyncRow }>(
      sql`select to_jsonb(t) as row from app.water_entries t where t.date = ${date} and t.deleted_at is null
          order by t.created_at, t.id`,
    );
    const entries = entryRows.map(({ row }) => resource<DiaryEntry>(diaryEntryEntity, row));
    const water = waterRows.map(({ row }) => resource<WaterEntry>(waterEntryEntity, row));
    return {
      date,
      entries,
      water,
      totals: totals(entries),
      waterMl: water.reduce((total, w) => total + w.amountMl, 0),
    };
  }

  /** The foods logged most recently, each as it was last logged. Quick-adds have no food and aren't listed. */
  @Get('recents')
  @Header('Cache-Control', 'no-store')
  async recents(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<DiaryRecentList> {
    const parsed = DiaryRecentsQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    await requireHealthData(tx);
    const { foodSource, foodRef, limit } = parsed.data;
    const { rows } =
      foodSource !== undefined && foodRef !== undefined
        ? await tx.execute<{ row: SyncRow }>(
            sql`select to_jsonb(t) as row
                from app.diary_entries t
                where t.food_source = ${foodSource} and t.food_ref = ${foodRef} and t.deleted_at is null
                order by t.created_at desc, t.id desc
                limit 1`,
          )
        : await tx.execute<{ row: SyncRow }>(
            sql`select row from (
                  select distinct on (t.food_source, t.food_ref) to_jsonb(t) as row, t.created_at, t.id
                  from app.diary_entries t where t.food_source is not null and t.deleted_at is null
                  order by t.food_source, t.food_ref, t.created_at desc, t.id desc
                ) last order by last.created_at desc, last.id desc limit ${limit ?? DEFAULT_RECENTS}`,
          );
    return {
      items: rows.map(({ row }) => {
        const { foodSource, foodRef, name, amount, amountUnit, servingUnit, servingCount, nutrients, date } =
          resource<DiaryEntry>(diaryEntryEntity, row);
        return {
          foodSource: foodSource!,
          foodRef: foodRef!,
          name: name!,
          amount: amount!,
          amountUnit: amountUnit!,
          servingUnit,
          servingCount,
          nutrients,
          lastDate: date,
        };
      }),
    };
  }
}
