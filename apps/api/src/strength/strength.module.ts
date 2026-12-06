import { Module } from '@nestjs/common';

import { ExerciseProgressController } from './exercise-progress.controller.js';
import { RoutineProgressionController } from './progression.controller.js';
import { RoutineFoldersController, RoutinesController } from './routines.controller.js';
import { WorkoutsController } from './workouts.controller.js';

@Module({
  controllers: [
    ExerciseProgressController,
    RoutineFoldersController,
    RoutinesController,
    RoutineProgressionController,
    WorkoutsController,
  ],
})
export class StrengthModule {}
