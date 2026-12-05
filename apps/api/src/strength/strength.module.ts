import { Module } from '@nestjs/common';

import { WorkoutsController } from './workouts.controller.js';

@Module({
  controllers: [WorkoutsController],
})
export class StrengthModule {}
