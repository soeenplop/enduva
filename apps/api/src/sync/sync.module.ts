import { type DynamicModule, Module } from '@nestjs/common';

import { type SyncEntity, SyncRegistry } from './entity.js';
import { SyncController } from './sync.controller.js';

@Module({})
export class SyncModule {
  static register(entities: readonly SyncEntity[]): DynamicModule {
    return {
      module: SyncModule,
      controllers: [SyncController],
      providers: [{ provide: SyncRegistry, useValue: new SyncRegistry(entities) }],
    };
  }
}
