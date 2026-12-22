// Worker entrypoint (`node dist/worker.js`, same image as the API): pg-boss jobs as `enduva_worker_login`
// (ADR-0002, 06-deployment → Connections). The `pgboss` schema comes from a migration; the
// worker only reads and writes jobs. Jobs that touch app data run in `withWorkerTx`.
//
// It handles one queue, `smoke`: at every start it enqueues one job and consumes it, which proves that enqueue and
// consume work. The deploy smoke test looks for that completed job. It also runs requested account
// deletions (src/account-deletion), purges the health data of users who withdrew their health-data consent 30 days ago
// (src/consent/health-purge.ts) and builds and expires data exports (src/data-export) at start and then every
// `DELETION_INTERVAL_MS` (ending revoked Watch sessions at Auth too, src/devices/session-end.ts), reconciles deletions
// and revoked sessions from Supabase Auth at start and then hourly (src/account-deletion/auth-reconcile.ts), and purges expired sync tombstones (src/sync/purge.ts) at start and then hourly. With Storage,
// it works the `activity-import` queue (src/activity-import/job.ts), cleans up imports past retention hourly and
// recomputes pending training loads (src/training-load/recompute.ts) every `LOAD_RECOMPUTE_INTERVAL_MS`. With
// `HEVY_KEY_ENCRYPTION_KEY`, it works the `hevy-sync` queue (src/hevy/sync.ts). With an AI
// provider, it writes the pending activity and workout analyses (src/ai/training/analysis.ts, workout-analysis.ts) every
// `ANALYSIS_INTERVAL_MS` and works
// the pending food recognitions (src/ai/nutrition/recognition.ts) every `RECOGNITION_INTERVAL_MS`; with Storage, it
// sweeps meal photos no recognition needs any more every `MEAL_PHOTO_SWEEP_INTERVAL_MINUTES`. It queues the weekly
// plan adaptations hourly and works them (src/plans/adaptation.ts), with the AI explanation when a provider is set.
import { createDatabase } from '@enduva/db';
import { type JobWithMetadata, PgBoss } from 'pg-boss';
import type pg from 'pg';
import { pino } from 'pino';

import { AuthAdminError, authUserDeleter, supabaseAuth } from './account-deletion/auth-admin.js';
import { MassDeletionError, reconcileFromAuth } from './account-deletion/auth-reconcile.js';
import { runSessionEnds, SessionSecretUnreadableError } from './devices/session-end.js';
import { purgedStreamObjects, sweepStreams } from './activities/streams.js';
import { recomputePendingLoads } from './training-load/recompute.js';
import {
  cleanUpImports,
  IMPORT_QUEUE,
  handleImportJob,
  type ImportJobData,
  markFailed,
  purgedImportFiles,
  runImport,
} from './activity-import/job.js';
import { parseInThread } from './activity-import/run-parse.js';
import { type PurgeDeps, RetryBackoff, runPendingDeletions } from './account-deletion/purge.js';
import { AppleAuthError } from './apple/apple-auth.js';
import { appleConfig } from './apple/apple-config.js';
import { appleTokenRevoker } from './apple/revoke.js';
import { InvalidEnvError, loadWorkerEnv, type WorkerEnv } from './config/env.js';
import { runExports } from './data-export/build.js';
import { runHealthDataPurges } from './consent/health-purge.js';
import { captureError, flushErrorTracking, initErrorTracking } from './error-tracking.js';
import { safeError } from './logging/safe-error.js';
import { deleteUserObjects, StorageError, supabaseStorage } from './storage/storage.js';
import { runStorageSweeps, type StorageSweep } from './storage/sweeps.js';
import { SyncRegistry, syncEntities } from './sync/entity.js';
import { openAiModels } from './ai/models.js';
import { analysePending } from './ai/training/analysis.js';
import { analysePendingWorkouts } from './ai/training/workout-analysis.js';
import { analyseOverallPending } from './ai/overall/analysis.js';
import { MEAL_PHOTO_SWEEP_INTERVAL_MINUTES, recognizePending, sweepMealPhotos } from './ai/nutrition/recognition.js';
import { workerRetryWithinQuota } from './ai/usage.js';
import { adaptPendingPlans, queueDueAdaptations } from './plans/adaptation.js';
import { purgeExpiredPlanDrafts } from './plans/purge-drafts.js';
import { allObjects, purgeSync } from './sync/purge.js';
import { hevyConfig } from './hevy/hevy-config.js';
import {
  handleHevySyncJob,
  HEVY_POLL_INTERVAL_MS,
  HEVY_QUEUE,
  type HevySyncJobData,
  queueDueHevySyncs,
} from './hevy/sync.js';
import { HevyApiError } from './hevy/hevy-api.js';

export const SMOKE_QUEUE = 'smoke';

function envOrExit(): WorkerEnv {
  try {
    return loadWorkerEnv(process.env);
  } catch (error) {
    if (!(error instanceof InvalidEnvError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return process.exit(1);
  }
}

const env = envOrExit();
initErrorTracking({ dsn: env.GLITCHTIP_DSN, service: 'worker', environment: env.NODE_ENV });
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'worker' } });

// One pool for pg-boss and for the jobs' own transactions (withWorkerTx).
const db = createDatabase({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  applicationName: 'enduva-worker',
});
const pool = db.$client;
pool.on('error', (error) => {
  logger.error({ err: safeError(error) }, 'idle database client failed');
  captureError(error);
});

// The login has no privileges of its own (NOINHERIT). Each connection switches to `enduva_worker` once, before its
// first query.
const switched = new WeakSet<pg.PoolClient>();
async function executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> {
  const client = await pool.connect();
  try {
    if (!switched.has(client)) {
      await client.query('set role enduva_worker');
      switched.add(client);
    }
    const result = await client.query(text, values);
    client.release();
    return result;
  } catch (error) {
    // A failed connection is destroyed, not reused.
    client.release(error instanceof Error ? error : true);
    throw error;
  }
}

const boss = new PgBoss({
  db: { executeSql },
  migrate: false,
  createSchema: false,
  schedule: false,
});
boss.on('error', (error) => {
  logger.error({ err: safeError(error) }, 'pg-boss error');
  captureError(error);
});

await boss.start();
await boss.work(SMOKE_QUEUE, async ([job]) => {
  logger.info({ jobId: job?.id }, 'smoke job consumed');
});
logger.info({ jobId: await boss.send(SMOKE_QUEUE, {}) }, 'smoke job enqueued');

// Sync retention (ADR-0004): tombstones and delivery-log rows older than 90 days. Counts only in the log.
const SYNC_PURGE_INTERVAL_MS = 60 * 60 * 1000;
// With AI configured, imported activities queue their analysis like pushed ones (task 1.9).
const aiModels = openAiModels(env);
const syncRegistry = new SyncRegistry(syncEntities(aiModels === undefined ? undefined : { quota: env.AI_DAILY_QUOTA }));
// Purged activity tombstones take their stream objects along after the commit, and the stream sweep removes objects no
// row names (superseded revisions, failed uploads, a failed removal). Without Storage both wait (ADR-0003).
const streamStorage =
  env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined
    ? undefined
    : supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
// Paused while the cutover guard is set (src/storage/sweeps.ts).
const storageSweeps: StorageSweep[] =
  streamStorage === undefined
    ? []
    : [
        {
          done: 'stream objects swept',
          failed: 'stream sweep failed, retrying on the next run',
          run: async () => ({ removed: await sweepStreams(db, streamStorage) }),
        },
        {
          done: 'activity imports cleaned up',
          failed: 'activity import cleanup failed, retrying on the next run',
          run: async () => ({ ...(await cleanUpImports(db, streamStorage)) }),
        },
      ];
const purgeSyncData = async (): Promise<void> => {
  try {
    // A failing user keeps their tombstones; the others are purged.
    const counts = await purgeSync(db, syncRegistry, {
      ...(streamStorage === undefined
        ? {}
        : { objects: allObjects(purgedStreamObjects(streamStorage), purgedImportFiles(streamStorage)) }),
      onError: (error) => {
        logger.error({ err: safeError(error) }, "a user's sync purge failed, retrying on the next run");
        captureError(error);
      },
    });
    if (counts.users > 0) logger.info(counts, 'expired sync data purged');
  } catch (error) {
    logger.error({ err: safeError(error) }, 'sync purge failed, retrying on the next run');
    captureError(error);
  }
  await runStorageSweeps(storageSweeps, {
    paused: env.AUTH_USERS_CREATED_AFTER !== undefined,
    onDone: (counts, message) => logger.info(counts, message),
    onError: (error, message) => {
      logger.error({ err: safeError(error), ...statusOf(error) }, message);
      captureError(error);
    },
  });
};
await purgeSyncData();
const syncPurgeTimer = setInterval(() => void purgeSyncData(), SYNC_PURGE_INTERVAL_MS);

// Meal photos (#590): swept every `MEAL_PHOTO_SWEEP_INTERVAL_MINUTES`, not hourly, so a Storage write that finishes
// after the API aborted its upload (and found the recognition gone, finished or its account deleted) is removed within
// minutes. The bucket only holds photos still waiting for their first call, so a run is cheap; runs don't overlap.
let mealPhotoSweepRunning = false;
const sweepPhotos = async (): Promise<void> => {
  // Paused during the cutover like the other sweeps (src/storage/sweeps.ts): it removes photos no row names.
  if (streamStorage === undefined || mealPhotoSweepRunning || env.AUTH_USERS_CREATED_AFTER !== undefined) return;
  mealPhotoSweepRunning = true;
  try {
    const removed = await sweepMealPhotos(db, streamStorage, (userId, error) => {
      logger.error(
        { err: safeError(error), ...statusOf(error) },
        'meal photo sweep failed for a user, retrying on the next run',
      );
      captureError(error, { userId });
    });
    if (removed > 0) logger.info({ removed }, 'meal photos swept');
  } catch (error) {
    logger.error({ err: safeError(error), ...statusOf(error) }, 'meal photo sweep failed, retrying on the next run');
    captureError(error);
  } finally {
    mealPhotoSweepRunning = false;
  }
};
await sweepPhotos();
const mealPhotoSweepTimer = setInterval(() => void sweepPhotos(), MEAL_PHOTO_SWEEP_INTERVAL_MINUTES * 60_000);

// File imports (ADR-0003 → File import), one at a time per worker: parsing runs in its own thread. Only the job id and
// the outcome code are logged, never file content. A failure that isn't the file's is retried by pg-boss and recorded
// as `internal_error` after the last attempt; an attempt that can't record it (or crashes, or expires) is reconciled by
// the hourly cleanup. pg-boss stores what a handler throws in the job row, so it only ever gets `ImportAttemptFailed`,
// which carries no detail: a database error's message can quote the stream data it was writing. Without Storage the
// jobs wait.
if (streamStorage !== undefined) {
  const importDeps = { db, storage: streamStorage, registry: syncRegistry, parse: parseInThread };
  await boss.work(
    IMPORT_QUEUE,
    { includeMetadata: true, batchSize: 1 },
    async ([job]: JobWithMetadata<ImportJobData>[]) => {
      if (job === undefined) return;
      const outcome = await handleImportJob(
        job,
        (data) => runImport(importDeps, data),
        (data) => markFailed(db, data, 'internal_error'),
        (error) => {
          logger.error({ err: safeError(error), ...statusOf(error), jobId: job.id }, 'activity import attempt failed');
          captureError(error);
        },
      );
      logger.info({ jobId: job.id, outcome }, 'activity import processed');
    },
  );
}

// Hevy sync (#293): one user's sync at a time per worker. Only the job id and the outcome code are logged, never
// workout data or the key; a Hevy error carries its status only. The handler gets the job's abort signal: once pg-boss
// expires an attempt, it makes no further request or write (its retry may already run beside it; the sync's row lock
// lets them take turns). Without the encryption key the jobs wait.
const hevy = hevyConfig(env);
let hevyTimer: NodeJS.Timeout | undefined;
if (hevy !== undefined) {
  const hevyDeps = { db, config: hevy };
  await boss.work(
    HEVY_QUEUE,
    { includeMetadata: true, batchSize: 1 },
    async ([job]: JobWithMetadata<HevySyncJobData>[]) => {
      if (job === undefined) return;
      const outcome = await handleHevySyncJob(hevyDeps, job, (error) => {
        logger.error({ err: safeError(error), ...statusOf(error), jobId: job.id }, 'Hevy sync attempt failed');
        captureError(error);
      });
      logger.info({ jobId: job.id, outcome }, 'Hevy sync processed');
    },
  );
  // The poll: syncs that are due (Hevy's webhook reports new workouts only), one waiting job per connection generation.
  // SQL checks for purged accounts. No user id in the log.
  const pollHevy = async (): Promise<void> => {
    try {
      const due = (await queueDueHevySyncs(db)).length;
      if (due > 0) logger.info({ due }, 'Hevy syncs due');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'Hevy poll failed, retrying on the next run');
      captureError(error);
    }
  };
  await pollHevy();
  hevyTimer = setInterval(() => void pollHevy(), HEVY_POLL_INTERVAL_MS);
} else logger.info('Hevy sync not configured: HEVY_KEY_ENCRYPTION_KEY is not set');

// Training load (ADR-0006): loads and daily series of users whose activities or thresholds changed. A run that is
// still going skips the next tick. Without Storage (streams) the requests wait.
const LOAD_RECOMPUTE_INTERVAL_MS = 15_000;
let loadTimer: NodeJS.Timeout | undefined;
if (streamStorage !== undefined) {
  const storage = streamStorage;
  let running = false;
  const recomputeLoads = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      // No user, activity or revision id in the log: counts only.
      let missingStreams = 0;
      const users = await recomputePendingLoads(
        db,
        storage,
        (error) => {
          logger.error({ err: safeError(error) }, "a user's training load recompute failed, retrying on the next run");
          captureError(error);
        },
        {
          onMissingStream: () => {
            missingStreams++;
          },
        },
      );
      if (missingStreams > 0)
        logger.warn(
          { missingStreams },
          'activity stream objects missing during training load recompute; keeping requests pending for recovery',
        );
      if (users > 0) logger.info({ users }, 'training loads recomputed');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'training load recompute failed, retrying on the next run');
      captureError(error);
    } finally {
      running = false;
    }
  };
  await recomputeLoads();
  loadTimer = setInterval(() => void recomputeLoads(), LOAD_RECOMPUTE_INTERVAL_MS);
}

// AI activity and workout analyses (task 1.9, #520) and overall analyses (#520): the pending ones, through the egress
// gate. Without a provider none is queued, so the job doesn't run. One run at a time; no user, activity, workout or
// version id in the log.
const ANALYSIS_INTERVAL_MS = 15_000;
let analysisTimer: NodeJS.Timeout | undefined;
if (aiModels !== undefined) {
  // A retry of invalid output is a second call: sent only while the quota has room for it.
  const aiDeps = {
    db,
    models: aiModels,
    storage: streamStorage,
    beforeRetry: workerRetryWithinQuota(env.AI_DAILY_QUOTA),
  };
  let running = false;
  const analyse = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const jobs = await analysePending(aiDeps, (error) => {
        logger.error({ err: safeError(error) }, 'an activity analysis failed');
        captureError(error);
      });
      if (jobs > 0) logger.info({ jobs }, 'activity analyses worked');
      const workoutJobs = await analysePendingWorkouts(aiDeps, (error) => {
        logger.error({ err: safeError(error) }, 'a workout analysis failed');
        captureError(error);
      });
      if (workoutJobs > 0) logger.info({ jobs: workoutJobs }, 'workout analyses worked');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing AI analyses failed, retrying on the next run');
      captureError(error);
    }
    // Overall analyses (#520), in the same run: both are slow model calls of the same kind.
    try {
      const jobs = await analyseOverallPending(aiDeps, (error) => {
        logger.error({ err: safeError(error) }, 'an overall analysis failed');
        captureError(error);
      });
      if (jobs > 0) logger.info({ jobs }, 'overall analyses worked');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing overall analyses failed, retrying on the next run');
      captureError(error);
    } finally {
      running = false;
    }
  };
  await analyse();
  analysisTimer = setInterval(() => void analyse(), ANALYSIS_INTERVAL_MS);
} else logger.info('AI not configured: activity analyses disabled');

// AI food recognitions (task 3.8a): the pending ones, through the egress gate. The user waits for them, so they are
// polled often (the scan is an index-only lookup). Without a provider none is queued. One run at a time; no user or
// recognition id in the log.
const RECOGNITION_INTERVAL_MS = 3_000;
let recognitionTimer: NodeJS.Timeout | undefined;
if (aiModels !== undefined) {
  const recognitionDeps = {
    db,
    models: aiModels,
    storage: streamStorage,
    beforeRetry: workerRetryWithinQuota(env.AI_DAILY_QUOTA),
  };
  let running = false;
  const recognize = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const jobs = await recognizePending(recognitionDeps, (error) => {
        logger.error({ err: safeError(error), ...statusOf(error) }, 'a food recognition failed');
        captureError(error);
      });
      if (jobs > 0) logger.info({ jobs }, 'food recognitions worked');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing food recognitions failed, retrying on the next run');
      captureError(error);
    } finally {
      running = false;
    }
  };
  await recognize();
  recognitionTimer = setInterval(() => void recognize(), RECOGNITION_INTERVAL_MS);
}

// Draft expiry runs even without AI or Storage credentials. Skip a tick if the previous sweep is still running.
const DRAFT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;
let sweepingDrafts = false;
const sweepDrafts = async (): Promise<void> => {
  if (sweepingDrafts) return;
  sweepingDrafts = true;
  try {
    const removed = await purgeExpiredPlanDrafts(db);
    if (removed > 0) logger.info({ removed }, 'expired plan drafts removed');
  } catch (error) {
    logger.error({ err: safeError(error) }, 'plan draft sweep failed, retrying on the next run');
    captureError(error);
  } finally {
    sweepingDrafts = false;
  }
};
await sweepDrafts();
const draftSweepTimer = setInterval(() => void sweepDrafts(), DRAFT_SWEEP_INTERVAL_MS);

// Weekly plan adaptation (task 4.5): every hour the current week of each active plan past its first week is queued
// once (the user's local week boundary passes at different hours), and pending adaptations, also requested ones, are
// worked every `ADAPTATION_INTERVAL_MS`. Without an AI provider the rule-based adaptation runs alone. One run at a
// time; counts only in the log.
const ADAPTATION_QUEUE_INTERVAL_MS = 60 * 60 * 1000;
const ADAPTATION_INTERVAL_MS = 15_000;
const adaptationDeps = {
  db,
  models: aiModels,
  quota: env.AI_DAILY_QUOTA,
  beforeRetry: workerRetryWithinQuota(env.AI_DAILY_QUOTA),
};
let adapting = false;
const adaptPlans = async (): Promise<void> => {
  if (adapting) return;
  adapting = true;
  try {
    const jobs = await adaptPendingPlans(adaptationDeps, (error) => {
      logger.error({ err: safeError(error) }, 'a plan adaptation failed');
      captureError(error);
    });
    if (jobs > 0) logger.info({ jobs }, 'plan adaptations worked');
  } catch (error) {
    logger.error({ err: safeError(error) }, 'listing plan adaptations failed, retrying on the next run');
    captureError(error);
  } finally {
    adapting = false;
  }
};
const queueAdaptations = async (): Promise<void> => {
  try {
    const queued = await queueDueAdaptations(db);
    if (queued > 0) logger.info({ queued }, 'weekly plan adaptations queued');
  } catch (error) {
    logger.error({ err: safeError(error) }, 'queueing plan adaptations failed, retrying on the next run');
    captureError(error);
  }
  await adaptPlans();
};
await queueAdaptations();
const adaptationQueueTimer = setInterval(() => void queueAdaptations(), ADAPTATION_QUEUE_INTERVAL_MS);
const adaptationTimer = setInterval(() => void adaptPlans(), ADAPTATION_INTERVAL_MS);

// Account deletion needs the Auth Admin API, and it and the data export need Storage. Without the credentials (local
// image checks) neither runs; requested deletions and exports stay pending, and deleted accounts stay refused.
const DELETION_INTERVAL_MS = 15_000;
let deletionTimer: NodeJS.Timeout | undefined;
const AUTH_RECONCILE_INTERVAL_MS = 60 * 60 * 1000;
let authReconcileTimer: NodeJS.Timeout | undefined;
if (env.SUPABASE_URL === undefined || env.SUPABASE_SECRET_KEY === undefined) {
  logger.warn('account deletion and data export disabled: SUPABASE_URL and SUPABASE_SECRET_KEY are not set');
} else {
  const storage = supabaseStorage(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  const purgeDeps: PurgeDeps = {
    db,
    deleteAuthUser: authUserDeleter(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY),
    deleteObjects: (userId) => deleteUserObjects(storage, userId),
    // Without the Apple key a deletion with a stored Apple token stays pending (and is logged) until it is set.
    revokeAppleToken: appleTokenRevoker(appleConfig(env)),
  };
  // A failing purge (e.g. Apple down for its revocation) waits and lets the deletions behind it run.
  const backoff = new RetryBackoff();
  const deletePendingAccounts = async (): Promise<void> => {
    try {
      // No user id in the log or the error event: it would outlive the deleted account.
      const { waiting } = await runPendingDeletions(
        purgeDeps,
        (_userId, error) => {
          logger.error(
            { err: safeError(error), ...statusOf(error) },
            'account deletion failed, retrying on the next run',
          );
          captureError(error);
        },
        { backoff },
      );
      if (waiting.length > 0)
        logger.info({ waiting: waiting.length }, 'account deletions wait for running jobs, retrying on the next run');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing pending account deletions failed');
      captureError(error);
    }
  };
  // No user id in the log or the error event: counts only.
  const purgeHealthData = async (): Promise<void> => {
    try {
      const counts = await runHealthDataPurges({ db, storage }, (error) => {
        logger.error(
          { err: safeError(error), ...statusOf(error) },
          'health-data purge failed, retrying on the next run',
        );
        captureError(error);
      });
      if (counts.purged > 0 || counts.objects > 0) logger.info(counts, 'health data purged');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing health-data purges failed');
      captureError(error);
    }
  };
  // No user or export id in the log: counts only.
  const exportData = async (): Promise<void> => {
    try {
      const { built, expired } = await runExports(
        { db, storage },
        (error) => {
          logger.error({ err: safeError(error), ...statusOf(error) }, 'data export step failed');
          captureError(error);
        },
        { pauseOrphanSweep: env.AUTH_USERS_CREATED_AFTER !== undefined },
      );
      if (built > 0 || expired > 0) logger.info({ built, expired }, 'data exports processed');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing data exports failed');
      captureError(error);
    }
  };
  // Revoked Watch sessions end at Auth (src/devices/session-end.ts). Without the key no secret is stored, so none waits.
  const auth = supabaseAuth(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  const sessionKey = env.APPLE_TOKEN_ENCRYPTION_KEY;
  // No user, device or session ID in the log: counts only.
  const endSessions = async (): Promise<void> => {
    if (sessionKey === undefined) return;
    try {
      const { ended, waiting } = await runSessionEnds({ db, auth, key: sessionKey }, (error) => {
        logger.error(
          {
            err: safeError(error),
            ...(error instanceof SessionSecretUnreadableError ? { unreadable: true } : {}),
          },
          'ending a revoked device session failed, retrying on the next run',
        );
        captureError(error);
      });
      // A banned user's sessions wait until the purge deletes the user: logged only when one ended.
      if (ended > 0) logger.info({ ended, waiting }, 'revoked device sessions processed');
    } catch (error) {
      logger.error({ err: safeError(error) }, 'listing revoked device sessions failed');
      captureError(error);
    }
  };
  // One run at a time: a slow run makes the timer skip a tick instead of overlapping.
  let running = false;
  const runAccountJobs = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await deletePendingAccounts();
      await purgeHealthData();
      await exportData();
      await endSessions();
    } finally {
      running = false;
    }
  };
  await runAccountJobs();
  deletionTimer = setInterval(() => void runAccountJobs(), DELETION_INTERVAL_MS);

  // Deletions and revoked sessions recorded at Auth (src/account-deletion/auth-reconcile.ts): at start, so a restored
  // database catches up at once, and then hourly. Counts only in the log.
  let reconciling = false;
  const reconcileAuth = async (): Promise<void> => {
    if (reconciling) return;
    reconciling = true;
    try {
      const result = await reconcileFromAuth(db, auth);
      if (result.marked > 0 || result.gone > 0 || result.sessions > 0)
        logger.warn(result, 'reconciled deletions and revoked sessions from Auth');
    } catch (error) {
      if (error instanceof MassDeletionError)
        logger.error(
          { gone: error.count },
          'accounts without an Auth user exceed the guard: confirm with account-admin reconcile --confirm-count',
        );
      else logger.error({ err: safeError(error), ...statusOf(error) }, 'Auth reconciliation failed, retrying later');
      captureError(error);
    } finally {
      reconciling = false;
    }
  };
  await reconcileAuth();
  authReconcileTimer = setInterval(() => void reconcileAuth(), AUTH_RECONCILE_INTERVAL_MS);
}

/** The HTTP status (and Apple's or Hevy's error code) of a failed Supabase, Apple or Hevy request, the only details logged about it. */
function statusOf(error: unknown): { status?: number; code?: string } {
  if (error instanceof AppleAuthError) return { status: error.status, code: error.code };
  if (error instanceof HevyApiError)
    return error.status === undefined ? { code: error.kind } : { status: error.status, code: error.kind };
  return error instanceof AuthAdminError || error instanceof StorageError ? { status: error.status } : {};
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'stopping');
    clearInterval(deletionTimer);
    clearInterval(authReconcileTimer);
    clearInterval(syncPurgeTimer);
    clearInterval(mealPhotoSweepTimer);
    clearInterval(loadTimer);
    clearInterval(analysisTimer);
    clearInterval(recognitionTimer);
    clearInterval(hevyTimer);
    clearInterval(draftSweepTimer);
    clearInterval(adaptationQueueTimer);
    clearInterval(adaptationTimer);
    void boss
      .stop()
      .then(() => pool.end())
      .then(flushErrorTracking)
      .then(() => process.exit(0));
  });
}
