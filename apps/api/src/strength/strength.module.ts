import { Module } from '@nestjs/common';

import { ExerciseProgressController } from './exercise-progress.controller.js';
import { RoutineFoldersController, RoutinesController } from './routines.controller.js';
import { WorkoutsController } from './workouts.controller.js';

@Module({
  controllers: [ExerciseProgressController, RoutineFoldersController, RoutinesController, WorkoutsController],
})
export class StrengthModule {}
