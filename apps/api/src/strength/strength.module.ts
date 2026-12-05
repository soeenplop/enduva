import { Module } from '@nestjs/common';

import { RoutineFoldersController, RoutinesController } from './routines.controller.js';
import { WorkoutsController } from './workouts.controller.js';

@Module({
  controllers: [RoutineFoldersController, RoutinesController, WorkoutsController],
})
export class StrengthModule {}
