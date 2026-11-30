// Guards CI's Supabase-backed e2e job: the job sets E2E_REQUIRE_SUPABASE=1, and Turbo's strict env mode passes it to
// this task only because turbo.json lists it in `passThroughEnv`. Without it a missing stack would skip every suite
// and the check would pass with no assertions. Runs only for `test:e2e` on GitHub Actions (the plain `test` task has
// no stack and no flag).
import { expect, it } from 'vitest';

const inCiE2e = process.env['GITHUB_ACTIONS'] === 'true' && process.env['npm_lifecycle_event'] === 'test:e2e';

it.runIf(inCiE2e)('receives E2E_REQUIRE_SUPABASE through Turbo in the CI e2e job', () => {
  expect(process.env['E2E_REQUIRE_SUPABASE']).toBe('1');
});
