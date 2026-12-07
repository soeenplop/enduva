import { Module } from '@nestjs/common';

import {
  CustomFoodsController,
  DiaryController,
  DiaryEntriesController,
  FavouriteFoodsController,
  WaterEntriesController,
} from './diary.controller.js';

@Module({
  controllers: [
    CustomFoodsController,
    FavouriteFoodsController,
    DiaryController,
    DiaryEntriesController,
    WaterEntriesController,
  ],
})
export class DiaryModule {}
