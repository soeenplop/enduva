import type { ActivityStream, EnduranceSport, TimeRange } from '../../src/index.js';
import hike from './hike.json' with { type: 'json' };
import ride from './ride.json' with { type: 'json' };
import run from './run.json' with { type: 'json' };
import swimPool from './swim-pool.json' with { type: 'json' };

/** A synthetic stream written by `generate.mjs`, with the noise-free values it was generated from. */
export interface Fixture {
  readonly description: string;
  readonly sport: EnduranceSport;
  readonly truth: {
    readonly distanceM: number;
    readonly elapsedS: number;
    readonly movingS: number;
    readonly elevationGainM?: number;
    readonly elevationLossM?: number;
  };
  /** Pool lengths (swim only). */
  readonly lengths?: readonly TimeRange[];
  readonly stream: ActivityStream;
}

export const fixtures = {
  run: run as Fixture,
  ride: ride as Fixture,
  hike: hike as Fixture,
  swimPool: swimPool as Fixture,
};
