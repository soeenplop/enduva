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
import type { Response } from 'express';

import { RequestTx } from '../db/request-transaction.js';
import type { SyncEntity } from '../sync/entity.js';
import { routineEntity, routineFolderEntity } from './entities.js';
import { create, listLive, readLive, remove, replace, resource } from './synced-resource.js';

/**
 * REST create, read, replace and delete of a synced strength entity (task 2.2) for the web editor; devices use the
 * sync push. Deleting a folder leaves its routines, which then count as unfiled.
 */
function crudController<T, L>(entity: SyncEntity) {
  class SyncedCrud {
    @Get()
    @Header('Cache-Control', 'no-store')
    async list(@RequestTx() tx: Transaction): Promise<L> {
      return { items: (await listLive(tx, entity)).map((row) => resource<T>(entity, row)) } as L;
    }

    @Get(':id')
    @Header('Cache-Control', 'no-store')
    async get(
      @RequestTx() tx: Transaction,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Res({ passthrough: true }) res: Response,
    ): Promise<T> {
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
  return SyncedCrud;
}

@Controller('routine-folders')
export class RoutineFoldersController extends crudController<RoutineFolder, RoutineFolderList>(routineFolderEntity) {}

@Controller('routines')
export class RoutinesController extends crudController<Routine, RoutineList>(routineEntity) {}
