import { Module } from '@nestjs/common';

import { FoodsController } from './foods.controller.js';

@Module({
  controllers: [FoodsController],
})
export class FoodsModule {}
