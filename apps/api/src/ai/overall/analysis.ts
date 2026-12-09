// The overall AI analysis (#520). `app.overall_analyses` holds its versions and is its queue: a request inserts a
// `pending` row, and the worker's `analyseOverallPending` works the pending rows through the egress gate
// (`runPrompt`), which checks the account and both consents (rows locked until the call) before any of the user's
// data is read: the context is loaded in the egress transaction. A job the gate refuses is dropped: its row is removed.
import { type Transaction, withWorkerScanTx, withWorkerTx } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { hasActiveConsent } from '../../consent/consent.js';
import { activeEnergyContext } from '../context/active-energy.js';
import { bodyContext } from '../context/body.js';
import { personalRecords, weeklyHistory, type PersonalRecord } from '../context/history.js';
import { loadBalance } from '../context/load-balance.js';
import { medicationContext } from '../context/medication.js';
import { nutritionContext } from '../context/nutrition.js';
import { sportsOverview } from '../context/sports.js';
import { strengthOverview } from '../context/strength-overview.js';
import { trainingLoadContext } from '../context/training-load.js';
import { aiEgressAllowed } from '../egress.js';
import { AI_FEATURES } from '../features.js';
import {
  type OverallContext,
  type OverallInput,
  overallAnalysisPrompt,
  overallInput,
} from '../prompts/overall-analysis.js';
import { type AiDeps, runPrompt } from '../run.js';

/** Days of nutrition in the context, today included. */
export const OVERALL_NUTRITION_DAYS = 14;
/** Days of the trend window the input summary names (8 weeks, today included). */
export const OVERALL_WINDOW_DAYS = 56;
/** Jobs per worker run; the rest wait for the next. */
const JOBS_PER_RUN = 5;

/** Whether the transaction's user has both consents the analysis's egress needs. */
export async function overallAnalysisConsented(tx: Transaction): Promise<boolean> {
  return (
    (await hasActiveConsent(tx, 'health_data')) && (await hasActiveConsent(tx, AI_FEATURES.overall_analysis.purpose))
  );
}

/** Where the context is read from: the user's local day and the instant the job runs. */
export interface OverallScope {
  /** `YYYY-MM-DD`, the user's local today. */
  readonly day: string;
  /** ISO 8601. */
  readonly at: string;
}

/**
 * The context of the overall analysis: every block the user has data for, nutrition, active energy and medication
 * only with the `ai_nutrition` consent (checked in their builders). Runs in the egress transaction, so that consent
 * holds until the call.
 */
export async function loadOverallContext(tx: Transaction, scope: OverallScope): Promise<OverallContext> {
  const sports = await sportsOverview(tx, { before: scope.at });
  const records: Record<string, readonly PersonalRecord[]> = {};
  for (const { sport } of sports?.sports ?? []) {
    const found = await personalRecords(tx, { before: scope.at, sport });
    if (found !== undefined) records[sport] = found;
  }
  return {
    trainingLoad: await trainingLoadContext(tx, scope),
    loadBalance: await loadBalance(tx, { day: scope.day }),
    sports,
    strength: await strengthOverview(tx, { before: scope.at }),
    nutrition: await nutritionContext(tx, { day: scope.day, days: OVERALL_NUTRITION_DAYS }),
    activeEnergy: await activeEnergyContext(tx, { day: scope.day }),
    medication: await medicationContext(tx, { day: scope.day }),
    body: await bodyContext(tx, { at: scope.at }),
    weeklyVolume: await weeklyHistory(tx, { before: scope.at }),
    personalRecords: Object.keys(records).length === 0 ? undefined : records,
  };
}

/**
 * What a version stores about its input: the eight-week trend window (medication periods reach back further and
 * personal records are all-time) and the blocks, no user data.
 */
export function inputSummary(scope: OverallScope, input: OverallInput) {
  const from = new Date(`${scope.day}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - (OVERALL_WINDOW_DAYS - 1));
  return { from: from.toISOString().slice(0, 10), to: scope.day, blocks: input.blocks, dropped: input.dropped };
}

/** Works one pending version. Returns what became of it; throws (after marking it `failed`) if the call failed. */
export async function analyseOverall(
  deps: Pick<AiDeps, 'db' | 'models'>,
  userId: string,
  id: string,
): Promise<'ready' | 'dropped' | 'gone'> {
  const result = await withWorkerTx(deps.db, userId, async (tx) => {
    // Match the egress lock order: account and consents, then the job. Keep the claim until the terminal write commits.
    const allowed = await aiEgressAllowed(tx, 'overall_analysis');
    const job = (
      await tx.execute<{ locale: 'de' | 'en'; day: string; at: string }>(
        sql`select p.locale, (now() at time zone p.time_zone)::date::text as day, to_jsonb(now()) #>> '{}' as at
            from app.overall_analyses o join app.profiles p on p.user_id = o.user_id
            where o.id = ${id} and o.status = 'pending'
            for update of o skip locked`,
      )
    ).rows[0];
    if (job === undefined) return { status: 'gone' } as const;

    let summary: ReturnType<typeof inputSummary> | undefined;
    let outcome;
    try {
      if (allowed)
        outcome = await runPrompt(
          // The gate already holds in this transaction. A savepoint lets us still mark the job failed if loading
          // context raises a SQL error. Usage for provider errors is recorded before the savepoint is released.
          { ...deps, egress: (_userId, _feature, run) => tx.transaction(run) },
          overallAnalysisPrompt,
          {
            userId,
            locale: job.locale,
            loadInput: async (egressTx) => {
              const input = overallInput(await loadOverallContext(egressTx, job));
              summary = inputSummary(job, input);
              return input;
            },
          },
        );
    } catch (error) {
      await tx.execute(
        sql`update app.overall_analyses set status = 'failed', completed_at = clock_timestamp() where id = ${id}`,
      );
      return { status: 'failed', error } as const;
    }
    if (outcome?.status !== 'done') {
      await tx.execute(sql`delete from app.overall_analyses where id = ${id}`);
      return { status: 'dropped' } as const;
    }
    await tx.execute(
      sql`update app.overall_analyses
          set status = 'ready', output = ${JSON.stringify(outcome.output)}::jsonb,
              input_summary = ${JSON.stringify(summary)}::jsonb, prompt = ${outcome.prompt}, model_id = ${outcome.modelId},
              locale = ${job.locale}, completed_at = clock_timestamp()
          where id = ${id}`,
    );
    return { status: 'ready' } as const;
  });
  if (result.status === 'failed') throw result.error;
  return result.status;
}

/**
 * The worker job: works the oldest pending versions, one at a time. A failure marks its version `failed` (the user
 * can generate again), is reported, and doesn't stop the others. Returns the number worked.
 */
export async function analyseOverallPending(deps: AiDeps, report: (error: unknown) => void): Promise<number> {
  const pending = await withWorkerScanTx(deps.db, async (tx) => {
    const { rows } = await tx.execute<{ id: string; user_id: string }>(
      sql`select id, user_id from app.overall_analyses where status = 'pending'
          order by requested_at limit ${JOBS_PER_RUN}`,
    );
    return rows;
  });
  for (const row of pending) {
    try {
      await analyseOverall(deps, row.user_id, row.id);
    } catch (error) {
      report(error);
    }
  }
  return pending.length;
}
