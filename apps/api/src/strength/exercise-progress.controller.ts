import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import type { ExerciseProgress } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';

import { assertHealthDataConsent } from '../consent/consent.js';
import { RequestTx } from '../db/request-transaction.js';
import { readExerciseProgress } from './exercise-progress.js';

/**
 * The user's progress on one exercise (task 2.10): per-workout bests and the all-time records over the completed sets
 * of their finished, live workouts; a workout still in progress doesn't count yet. Like the other workout reads, it
 * needs the health-data consent (`403 consent_required`). Progress follows workout references, so a deleted catalog entry still
 * shows the caller's own workout history. Without eligible sets in the caller's workouts, progress is empty.
 */
@Controller('exercises')
export class ExerciseProgressController {
  @Get(':id/progress')
  @Header('Cache-Control', 'no-store')
  async get(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<ExerciseProgress> {
    await assertHealthDataConsent(tx);
    return readExerciseProgress(tx, id);
  }
}
