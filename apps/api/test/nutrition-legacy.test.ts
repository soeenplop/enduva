// The pre-#496 goal columns the API still writes during the expand step, for an API version still running.
import { describe, expect, it } from 'vitest';

import { legacyGoalColumns } from '../src/nutrition/nutrition.controller.js';

describe('legacyGoalColumns', () => {
  it('maps estimate to off and measure to partial or full with the share', () => {
    expect(legacyGoalColumns({ activitySource: 'estimate', activeEnergyShare: 0.7 })).toEqual({
      dynamicMode: 'off',
      trainingEnergyFactor: null,
    });
    expect(legacyGoalColumns({ activitySource: 'measure', activeEnergyShare: 0.5 })).toEqual({
      dynamicMode: 'partial',
      trainingEnergyFactor: 0.5,
    });
    expect(legacyGoalColumns({ activitySource: 'measure', activeEnergyShare: 1 })).toEqual({
      dynamicMode: 'full',
      trainingEnergyFactor: 1,
    });
  });
});
