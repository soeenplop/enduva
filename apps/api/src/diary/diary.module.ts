import { Module } from '@nestjs/common';

import {
  CustomFoodsController,
  DiaryController,
  DiaryEntriesController,
  FavouriteFoodsController,
  WaterEntriesController,
} from './diary.controller.js';
import { DishesController, LeftoversController, RecipesController } from './dishes.controller.js';

@Module({
  controllers: [
    CustomFoodsController,
    FavouriteFoodsController,
    DiaryController,
    DiaryEntriesController,
    WaterEntriesController,
    LeftoversController,
    RecipesController,
    DishesController,
  ],
})
export class DiaryModule {}
