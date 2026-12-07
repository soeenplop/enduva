import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { Routine, RoutineFolder, RoutineFolderList, RoutineList } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';
import type { Response } from 'express';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { healthDataVisible, type SyncEntity } from '../sync/entity.js';
import { routineEntity, routineFolderEntity } from './entities.js';
import { create, listLive, readLive, remove, replace, resource } from './synced-resource.js';

/**
 * REST read, create, replace and delete of one synced entity (tasks 2.2, 3.3) for the web; devices use the sync push.
 * Writes take the whole payload and run the entity's admission check, like a sync upsert.
 */
export function itemController<T>(entity: SyncEntity) {
  class SyncedItem {
    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async get(
      @RequestTx() tx: Transaction,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Res({ passthrough: true }) res: Response,
    ): Promise<T> {
      // Health data stays hidden after the consent is withdrawn, like in sync (task 0.13a).
      if (entity.healthData === true && !(await healthDataVisible(tx))) throw new ProblemException('consent_required');
      return resource<T>(entity, await readLive(tx, entity, id, res));
    }

    @Post()
    @HttpCode(201)
    @Header('Cache-Control', 'no-store')
    async create(
      @RequestTx() tx: Transaction,
      @Body() body: unknown,
      @Res({ passthrough: true }) res: Response,
    ): Promise<T> {
      return resource<T>(entity, await create(tx, entity, body, res));
    }

    @Put(':id')
    @Header('Cache-Control', 'no-store')
    async replace(
      @RequestTx() tx: Transaction,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Body() body: unknown,
      @Headers('if-match') ifMatch: string | undefined,
      @Res({ passthrough: true }) res: Response,
    ): Promise<T> {
      return resource<T>(entity, await replace(tx, entity, id, body, ifMatch, res));
    }

    @Delete(':id')
    @HttpCode(204)
    @Header('Cache-Control', 'no-store')
    async delete(
      @RequestTx() tx: Transaction,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Headers('if-match') ifMatch: string | undefined,
    ): Promise<void> {
      await remove(tx, entity, id, ifMatch);
    }
  }
  return SyncedItem;
}

/** `itemController` plus a list of all live rows in `order` (over the alias `t`). */
export function crudController<T, L>(entity: SyncEntity, order: SQL) {
  class SyncedCrud extends itemController<T>(entity) {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@RequestTx() tx: Transaction): Promise<L> {
      return { items: (await listLive(tx, entity, order)).map((row) => resource<T>(entity, row)) } as L;
    }
  }
  return SyncedCrud;
}

const bySortOrder = sql`t.sort_order, t.name`;

/** Deleting a folder leaves its routines, which then count as unfiled. */
@Controller('routine-folders')
export class RoutineFoldersController extends crudController<RoutineFolder, RoutineFolderList>(
  routineFolderEntity,
  bySortOrder,
) {}

@Controller('routines')
export class RoutinesController extends crudController<Routine, RoutineList>(routineEntity, bySortOrder) {}
