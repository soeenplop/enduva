import { Module } from '@nestjs/common';

import { FoodsController } from './foods.controller.js';
import { OFF_PRODUCTS, OffApi } from './off-api.js';

@Module({
  controllers: [FoodsController],
  providers: [{ provide: OFF_PRODUCTS, useValue: new OffApi() }],
})
export class FoodsModule {}
