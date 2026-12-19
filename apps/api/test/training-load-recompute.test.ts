// Unit regression tests for hardening the training load recompute worker (#327):
// - binding stream bytes to the scanned revision and guarding writes against concurrent uploads,
// - per-user serialization across concurrent workers and workout backfill marker re-checks,
// - diagnostic reporting and recovery when a stream object is missing and later restored.
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { STREAM_FORMAT } from '@enduva/contracts';
import type { Database, Transaction } from '@enduva/db';
import { sessionLoad } from '@enduva/domain';
import { describe, expect, it } from 'vitest';

import { STREAM_BUCKET, streamObjectPath } from '../src/activities/streams.js';
import type { Storage } from '../src/storage/storage.js';
import { refreshActivityLoad } from '../src/training-load/activity-load.js';
import {
  backfillUserWorkoutLoads,
  type MissingStream,
  recomputeConsentedUserLoad,
} from '../src/training-load/recompute.js';
import { thresholdsVersion } from '../src/training-load/thresholds.js';

const USER_ID = '00000001-0000-4000-8000-000000000001';
/** The fake user's load settings: the TSS model, so `sessionLoad` without options gives the same values. */
const SETTINGS = { model: 'tss', sex: null } as const;
const ACTIVITY_1 = '0000000a-0000-4000-8000-000000000001';
const ACTIVITY_2 = '0000000a-0000-4000-8000-000000000002';
const REV_A = '10000000-0000-4000-8000-00000000000a';
const REV_B = '10000000-0000-4000-8000-00000000000b';

function streamWithHr(heartRate: number, samples = 1800) {
  const time = Array.from({ length: samples }, (_, i) => i);
  return {
    format: STREAM_FORMAT,
    time,
    heartRate: time.map(() => heartRate),
  };
}

function gzipStream(heartRate: number): Buffer {
  return gzipSync(JSON.stringify(streamWithHr(heartRate)));
}

function bytesStream(data: Buffer): ReadableStream<Uint8Array> {
  return Readable.toWeb(Readable.from([data])) as ReadableStream<Uint8Array>;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface ActivityState {
  readonly id: string;
  readonly sport: 'run';
  readonly localDate: string;
  readonly durationS: number;
  readonly avgHeartRate: number | null;
  readonly rpe: number | null;
  version: number;
  deleted: boolean;
  revision: string | null;
  load?: {
    loadValue: number | null;
    method: string | null;
    intensityFactor: number | null;
    isEstimate: boolean;
    activityVersion: number;
    streamRevision: string | null;
    localDate: string | null;
    thresholdsVersion: string;
  };
}

interface RecomputeRequest {
  fromDate: string;
  requestedAt: string;
}

/**
 * In-memory PostgreSQL stand-in with a real per-user `sync_state` mutex so unit tests can exercise concurrent
 * recomputes, concurrent stream replacements during `Storage.open`, and missing/restored stream recovery without
 * needing a running Supabase stack.
 */
function createFakeEnv(initial: {
  activities: ActivityState[];
  lthr: number;
  hrRest: number;
  today: string;
  recompute?: RecomputeRequest;
  backfillMarker?: boolean;
}) {
  const activities = new Map(initial.activities.map((a) => [a.id, a]));
  let lthr = initial.lthr;
  const hrRest = initial.hrRest;
  let recompute: RecomputeRequest | undefined = initial.recompute ? { ...initial.recompute } : undefined;
  let backfillMarker = initial.backfillMarker ?? false;
  let daily: { date: string; load: number; ctl: number; atl: number; tsb: number }[] = [];
  let reqSeq = 1;
  const events: string[] = [];

  // Per-user `app.sync_state` row lock held from `lockSyncFeed` until `commit`/`rollback`.
  let lockHolder: number | null = null;
  const lockWaiters: (() => void)[] = [];
  let nextTxId = 1;

  const acquireSyncLock = async (txId: number) => {
    events.push(`tx${txId}:lock_request`);
    if (lockHolder !== null && lockHolder !== txId) {
      await new Promise<void>((resolve) => lockWaiters.push(resolve));
    }
    lockHolder = txId;
    events.push(`tx${txId}:lock_acquired`);
  };

  const releaseSyncLock = (txId: number) => {
    if (lockHolder !== txId) return;
    lockHolder = null;
    events.push(`tx${txId}:lock_released`);
    lockWaiters.shift()?.();
  };

  const nextTimestamp = () => `2026-12-10T12:00:00.${String(++reqSeq).padStart(6, '0')}Z`;

  const isStale = (a: ActivityState) =>
    a.load === undefined ||
    a.load.localDate === null ||
    a.load.activityVersion !== a.version ||
    a.load.streamRevision !== a.revision;

  const db = {
    $client: {
      connect: () => {
        const txId = nextTxId++;
        const client = Object.assign(new EventEmitter(), {
          query: async (input: string | { readonly text: string; readonly values?: unknown[] }, params?: unknown[]) => {
            const text = (typeof input === 'string' ? input : input.text).replace(/\s+/g, ' ').trim().toLowerCase();
            const values = params ?? (typeof input === 'string' ? [] : (input.values ?? []));
            const ok = (rows: unknown[] = [], rowCount = rows.length) => ({
              rows,
              rowCount,
              command: '',
              fields: [],
            });

            if (text === 'begin' || text.startsWith('select set_config')) return ok();
            if (text === 'commit' || text === 'rollback') {
              releaseSyncLock(txId);
              return ok();
            }
            if (text.includes('from app.sync_state') && text.includes('for update')) {
              await acquireSyncLock(txId);
              return ok([{ '?column?': 1 }]);
            }
            if (text.includes('from app.consents')) return ok([{ '?column?': 1 }]);
            if (text.startsWith('select 1 from app.workout_load_backfill')) {
              return ok(backfillMarker ? [{ '?column?': 1 }] : []);
            }
            if (text.startsWith('delete from app.workout_load_backfill')) {
              const count = backfillMarker ? 1 : 0;
              backfillMarker = false;
              return ok([], count);
            }
            if (text.includes('from app.workouts') && text.includes('least(')) {
              return ok([{ from: initial.today }]);
            }
            if (text.includes('from app.profiles p left join app.training_load_recompute r')) {
              events.push(`tx${txId}:read_pending`);
              return ok([
                {
                  from_date: recompute?.fromDate ?? null,
                  requested_at: recompute?.requestedAt ?? null,
                  today: initial.today,
                },
              ]);
            }
            if (text.includes('from app.activities a left join app.activity_streams s') && text.includes('as stale')) {
              if (text.includes('where a.id =')) {
                const a = activities.get(String(values[0]));
                if (a === undefined || a.deleted) return ok([]);
                return ok([
                  {
                    id: a.id,
                    local_date: a.localDate,
                    loaded_date: a.load?.localDate ?? null,
                    revision: a.revision,
                    stale: isStale(a),
                    thresholds_version: a.load?.thresholdsVersion ?? null,
                  },
                ]);
              }
              const from = String(values[0]);
              const rows = [...activities.values()]
                .filter((a) => !a.deleted && (from === '-infinity' || a.localDate >= from))
                .map((a) => ({
                  id: a.id,
                  local_date: a.localDate,
                  loaded_date: a.load?.localDate ?? null,
                  revision: a.revision,
                  stale: isStale(a),
                  thresholds_version: a.load?.thresholdsVersion ?? null,
                }));
              return ok(rows);
            }
            if (
              text.includes('from app.activities a left join app.activity_streams s') &&
              text.includes('as deleted')
            ) {
              const a = activities.get(String(values[0]));
              if (a === undefined) return ok([]);
              return ok([
                {
                  sport: a.sport,
                  local_date: a.localDate,
                  duration_s: a.durationS,
                  moving_time_s: null,
                  distance_m: null,
                  avg_heart_rate: a.avgHeartRate,
                  rpe: a.rpe,
                  version: a.version,
                  revision: a.revision,
                  deleted: a.deleted,
                  loaded_date: a.load?.localDate ?? null,
                  loaded_revision: a.load?.streamRevision ?? null,
                },
              ]);
            }
            if (text.includes('from app.user_thresholds')) {
              return ok([{ source: 'user', validFrom: '2026-01-01', lthr, hrRest }]);
            }
            if (text.includes('select birth_date::text, hr_max_formula from app.profiles')) {
              return ok([{ birth_date: null }]);
            }
            if (text.includes('select load_model, sex from app.profiles')) {
              return ok([{ load_model: SETTINGS.model, sex: SETTINGS.sex }]);
            }
            if (
              text.startsWith('insert into app.vo2max_estimates') ||
              text.startsWith('delete from app.vo2max_estimates')
            )
              return ok();
            if (text.startsWith('insert into app.activity_load')) {
              const activityId = String(values[0]);
              const expectedRevision = (values[6] as string | null) ?? null;
              const checkActivityId = String(values[10]);
              const checkExpectedRevision = (values[11] as string | null) ?? null;
              const loadedRevision = values.length > 12 ? ((values[12] as string | null) ?? null) : undefined;
              const a = activities.get(checkActivityId);
              if (a === undefined || a.revision !== checkExpectedRevision) return ok([], 0);
              if (loadedRevision !== undefined && a.load !== undefined && a.load.streamRevision !== loadedRevision)
                return ok([], 0);
              a.load = {
                loadValue: (values[1] as number | null) ?? null,
                method: (values[2] as string | null) ?? null,
                intensityFactor: (values[3] as number | null) ?? null,
                isEstimate: Boolean(values[4]),
                activityVersion: Number(values[5]),
                streamRevision: expectedRevision,
                localDate: String(values[7]),
                thresholdsVersion: String(values[8]),
              };
              events.push(`tx${txId}:write_load:${activityId}:${expectedRevision ?? 'null'}`);
              return ok([], 1);
            }
            if (text.includes('from app.workouts w left join app.workout_load l')) return ok([]);
            if (text.includes('from app.daily_training_load') && text.includes('order by date desc limit 1')) {
              return ok([]);
            }
            if (text.includes('from app.activity_load l join app.activities a')) {
              const rows = [...activities.values()]
                .filter((a) => !a.deleted && a.load?.loadValue != null)
                .map((a) => ({
                  date: a.load!.localDate!,
                  load: a.load!.loadValue!,
                  method: a.load!.method!,
                  sport: a.sport,
                  isEstimate: a.load!.isEstimate,
                }))
                .sort((x, y) => x.date.localeCompare(y.date));
              return ok(rows);
            }
            if (text.includes('min(date)::text as first')) {
              return ok([
                {
                  first: daily[0]?.date ?? null,
                  last: daily.at(-1)?.date ?? null,
                },
              ]);
            }
            if (text.startsWith('insert into app.daily_training_load')) {
              const rows = JSON.parse(String(values[0])) as typeof daily;
              const byDate = new Map(daily.map((d) => [d.date, d]));
              for (const r of rows) byDate.set(r.date, r);
              daily = [...byDate.values()].sort((x, y) => x.date.localeCompare(y.date));
              events.push(`tx${txId}:write_series:${rows.at(-1)?.load.toFixed(2) ?? 'empty'}`);
              return ok([], rows.length);
            }
            if (text.startsWith('update app.training_load_recompute')) {
              const newFrom = String(values[0]);
              const expectedRequestedAt = String(values[1]);
              const expectedFrom = String(values[2]);
              if (
                recompute !== undefined &&
                recompute.requestedAt === expectedRequestedAt &&
                recompute.fromDate === expectedFrom
              ) {
                recompute = { fromDate: newFrom, requestedAt: nextTimestamp() };
                events.push(`tx${txId}:defer_recompute:${newFrom}`);
                return ok([], 1);
              }
              return ok([], 0);
            }
            if (text.startsWith('insert into app.training_load_recompute')) {
              const fromDate = String(values[0]);
              recompute = {
                fromDate: recompute === undefined || fromDate < recompute.fromDate ? fromDate : recompute.fromDate,
                requestedAt: nextTimestamp(),
              };
              events.push(`tx${txId}:queue_recompute:${recompute.fromDate}`);
              return ok([], 1);
            }
            if (text.startsWith('delete from app.training_load_recompute')) {
              const expectedRequestedAt = String(values[0]);
              const expectedFrom = String(values[1]);
              if (
                recompute !== undefined &&
                recompute.requestedAt === expectedRequestedAt &&
                recompute.fromDate === expectedFrom
              ) {
                recompute = undefined;
                events.push(`tx${txId}:delete_recompute`);
                return ok([], 1);
              }
              return ok([], 0);
            }
            throw new Error(`Unexpected SQL in fake DB: ${text}`);
          },
          release: () => undefined,
        });
        return Promise.resolve(client);
      },
    },
  } as unknown as Database;

  return {
    db,
    activities,
    events,
    getDaily: () => daily,
    getRecompute: () => recompute,
    hasBackfillMarker: () => backfillMarker,
    setLthr: (value: number) => {
      lthr = value;
      recompute = {
        fromDate: recompute === undefined || '2026-12-01' < recompute.fromDate ? '2026-12-01' : recompute.fromDate,
        requestedAt: nextTimestamp(),
      };
    },
    commitReplacementUpload: (activityId: string, revision: string, hr: number) => {
      const a = activities.get(activityId)!;
      a.revision = revision;
      const computed = sessionLoad(
        { sport: 'run', durationS: a.durationS, stream: streamWithHr(hr) },
        { lthr, hrRest },
      )!;
      a.load = {
        loadValue: computed.load,
        method: computed.method,
        intensityFactor: computed.intensityFactor,
        isEstimate: computed.isEstimate,
        activityVersion: a.version,
        streamRevision: revision,
        localDate: a.localDate,
        thresholdsVersion: thresholdsVersion({ lthr, hrRest }, SETTINGS),
      };
      recompute = {
        fromDate: recompute === undefined || a.localDate < recompute.fromDate ? a.localDate : recompute.fromDate,
        requestedAt: nextTimestamp(),
      };
    },
  };
}

function memoryStorage(objects: Map<string, Buffer>, onOpen?: (path: string) => Promise<void> | void): Storage {
  return {
    listBuckets: () => Promise.resolve([STREAM_BUCKET]),
    listObjects: () => Promise.resolve([...objects.keys()]),
    listAll: () => Promise.resolve([]),
    listUnder: () => Promise.resolve([]),
    download: (bucket, path) => Promise.resolve(bucket === STREAM_BUCKET ? objects.get(path) : undefined),
    open: async (bucket, path) => {
      await onOpen?.(path);
      const data = bucket === STREAM_BUCKET ? objects.get(path) : undefined;
      return data === undefined ? undefined : bytesStream(data);
    },
    upload: (_bucket, path, body) => {
      objects.set(path, Buffer.from(body));
      return Promise.resolve();
    },
    remove: (_bucket, paths) => {
      for (const path of paths) objects.delete(path);
      return Promise.resolve();
    },
    signUpload: () => Promise.reject(new Error('unused')),
  };
}

describe('training load recompute hardening (#327)', () => {
  it('skips writing when refreshActivityLoad detects a stream revision mismatch or write-time conflict', async () => {
    const writes: string[] = [];
    const makeTx = (revisionInDb: string | null, insertRowCount: number): Transaction =>
      ({
        execute: (query: unknown) => {
          const text = JSON.stringify(query);
          if (text.includes('as deleted')) {
            return Promise.resolve({
              rows: [
                {
                  sport: 'run',
                  local_date: '2026-12-08',
                  duration_s: 1800,
                  moving_time_s: null,
                  distance_m: null,
                  avg_heart_rate: null,
                  rpe: null,
                  version: 1,
                  revision: revisionInDb,
                  deleted: false,
                  loaded_date: '2026-12-08',
                  loaded_revision: REV_A,
                },
              ],
              rowCount: 1,
            });
          }
          if (text.includes('user_thresholds')) {
            return Promise.resolve({
              rows: [{ source: 'user', validFrom: '2026-01-01', lthr: 160, hrRest: 50 }],
              rowCount: 1,
            });
          }
          if (text.includes('birth_date')) return Promise.resolve({ rows: [{ birth_date: null }], rowCount: 1 });
          if (text.includes('activity_load')) {
            writes.push('insert_load');
            return Promise.resolve({ rows: [], rowCount: insertRowCount });
          }
          return Promise.resolve({ rows: [], rowCount: 0 });
        },
      }) as unknown as Transaction;

    // Revision already moved to B before refreshActivityLoad reads the activity: never writes activity_load.
    const preWrite = await refreshActivityLoad(
      makeTx(REV_B, 1),
      ACTIVITY_1,
      { revision: REV_A, stream: streamWithHr(130) },
      false,
    );
    expect(preWrite).toBe('stale_revision');
    expect(writes).toEqual([]);

    // Revision matched on read, but a concurrent upload committed before the guarded INSERT (rowCount = 0).
    const writeTime = await refreshActivityLoad(
      makeTx(REV_A, 0),
      ACTIVITY_1,
      { revision: REV_A, stream: streamWithHr(130) },
      false,
    );
    expect(writeTime).toBe('stale_revision');
    expect(writes).toEqual(['insert_load']);
  });

  it('does not stamp revision A load as revision B when a replacement upload commits during Storage.open', async () => {
    const env = createFakeEnv({
      activities: [
        {
          id: ACTIVITY_1,
          sport: 'run',
          localDate: '2026-12-08',
          durationS: 1800,
          avgHeartRate: null,
          rpe: null,
          version: 1,
          deleted: false,
          revision: REV_A,
          load: {
            loadValue: 25,
            method: 'hrtss',
            intensityFactor: 0.7,
            isEstimate: false,
            activityVersion: 1,
            streamRevision: REV_A,
            localDate: '2026-12-08',
            thresholdsVersion: thresholdsVersion({ lthr: 150, hrRest: 50 }, SETTINGS),
          },
        },
      ],
      lthr: 170,
      hrRest: 50,
      today: '2026-12-10',
      recompute: { fromDate: '2026-12-08', requestedAt: '2026-12-10T12:00:00.000001Z' },
    });

    const objects = new Map<string, Buffer>([
      [streamObjectPath(USER_ID, ACTIVITY_1, REV_A), gzipStream(120)],
      [streamObjectPath(USER_ID, ACTIVITY_1, REV_B), gzipStream(165)],
    ]);
    const entered = deferred();
    const release = deferred();
    const storage = memoryStorage(objects, async (path) => {
      if (path === streamObjectPath(USER_ID, ACTIVITY_1, REV_A)) {
        entered.resolve();
        await release.promise;
      }
    });

    const run = recomputeConsentedUserLoad(env.db, storage, USER_ID);
    await entered.promise;

    // Concurrent replacement upload commits revision B (higher HR -> much higher load).
    env.commitReplacementUpload(ACTIVITY_1, REV_B, 165);
    const loadB = env.activities.get(ACTIVITY_1)!.load!.loadValue!;
    const loadA = sessionLoad(
      { sport: 'run', durationS: 1800, stream: streamWithHr(120) },
      { lthr: 170, hrRest: 50 },
    )!.load;
    expect(loadB).toBeGreaterThan(loadA * 2);

    release.resolve();
    expect(await run).toBe(true);

    // Revision B's load was preserved, never overwritten with A stamped as B.
    expect(env.activities.get(ACTIVITY_1)!.load).toMatchObject({
      streamRevision: REV_B,
      loadValue: loadB,
    });
    expect(env.getDaily().find((d) => d.date === '2026-12-08')!.load).toBeCloseTo(loadB);
    // Upload's newer recompute request was not deleted by the earlier worker run.
    expect(env.getRecompute()).toBeDefined();
    expect(await recomputeConsentedUserLoad(env.db, memoryStorage(objects), USER_ID)).toBe(true);
    expect(env.getRecompute()).toBeUndefined();
    expect(env.activities.get(ACTIVITY_1)!.load!.loadValue).toBeCloseTo(loadB);
  });

  it('serializes concurrent workers for the same user on the feed lock and re-checks the backfill marker', async () => {
    const env = createFakeEnv({
      activities: [
        {
          id: ACTIVITY_1,
          sport: 'run',
          localDate: '2026-12-08',
          durationS: 1800,
          avgHeartRate: null,
          rpe: null,
          version: 1,
          deleted: false,
          revision: REV_A,
          load: {
            loadValue: 40,
            method: 'hrtss',
            intensityFactor: 0.9,
            isEstimate: false,
            activityVersion: 1,
            streamRevision: REV_A,
            localDate: '2026-12-08',
            thresholdsVersion: thresholdsVersion({ lthr: 150, hrRest: 50 }, SETTINGS),
          },
        },
      ],
      lthr: 160,
      hrRest: 50,
      today: '2026-12-10',
      recompute: { fromDate: '2026-12-08', requestedAt: '2026-12-10T12:00:00.000001Z' },
      backfillMarker: true,
    });

    const objects = new Map<string, Buffer>([[streamObjectPath(USER_ID, ACTIVITY_1, REV_A), gzipStream(145)]]);
    const entered = deferred();
    const release = deferred();
    let opens = 0;
    const storage1 = memoryStorage(objects, async () => {
      if (++opens === 1) {
        entered.resolve();
        await release.promise;
      }
    });

    const worker1 = recomputeConsentedUserLoad(env.db, storage1, USER_ID);
    await entered.promise;

    // Worker 2 starts while Worker 1 holds the sync_state lock; a newer threshold change arrives meanwhile.
    const worker2 = recomputeConsentedUserLoad(env.db, memoryStorage(objects), USER_ID);
    await Promise.resolve();
    env.setLthr(180);

    release.resolve();
    expect(await Promise.all([worker1, worker2])).toEqual([true, true]);

    // Worker 2 ran strictly after Worker 1 released the lock, so the final daily row has LTHR 180's load.
    const expectedNewLoad = sessionLoad(
      { sport: 'run', durationS: 1800, stream: streamWithHr(145) },
      { lthr: 180, hrRest: 50 },
    )!.load;
    expect(env.activities.get(ACTIVITY_1)!.load!.loadValue).toBeCloseTo(expectedNewLoad);
    expect(env.getDaily().find((d) => d.date === '2026-12-08')!.load).toBeCloseTo(expectedNewLoad);
    expect(env.getRecompute()).toBeUndefined();
    expect(env.events.indexOf('tx1:lock_released')).toBeLessThan(env.events.indexOf('tx2:lock_acquired'));

    // Concurrent backfill markers: only the first worker runs the backfill; the second sees the marker gone.
    const [b1, b2] = await Promise.all([
      backfillUserWorkoutLoads(env.db, memoryStorage(objects), USER_ID),
      backfillUserWorkoutLoads(env.db, memoryStorage(objects), USER_ID),
    ]);
    expect([b1, b2].toSorted((a, b) => Number(a) - Number(b))).toEqual([false, true]);
    expect(env.hasBackfillMarker()).toBe(false);
  });

  it('reports missing stream objects, keeps the request queued, and repairs once restored', async () => {
    const initialLoad = sessionLoad(
      { sport: 'run', durationS: 1800, stream: streamWithHr(145) },
      { lthr: 150, hrRest: 50 },
    )!;
    const env = createFakeEnv({
      activities: [
        {
          id: ACTIVITY_1,
          sport: 'run',
          localDate: '2026-12-08',
          durationS: 1800,
          avgHeartRate: null,
          rpe: null,
          version: 1,
          deleted: false,
          revision: REV_A,
          load: {
            loadValue: initialLoad.load,
            method: initialLoad.method,
            intensityFactor: initialLoad.intensityFactor,
            isEstimate: initialLoad.isEstimate,
            activityVersion: 1,
            streamRevision: REV_A,
            localDate: '2026-12-08',
            thresholdsVersion: thresholdsVersion({ lthr: 150, hrRest: 50 }, SETTINGS),
          },
        },
        {
          id: ACTIVITY_2,
          sport: 'run',
          localDate: '2026-12-09',
          durationS: 3600,
          avgHeartRate: null,
          rpe: 8,
          version: 1,
          deleted: false,
          revision: null,
        },
      ],
      lthr: 170,
      hrRest: 50,
      today: '2026-12-10',
      recompute: { fromDate: '2026-12-01', requestedAt: '2026-12-10T12:00:00.000001Z' },
    });

    const objects = new Map<string, Buffer>();
    const storage = memoryStorage(objects);
    const missing: MissingStream[] = [];

    // First run: stream object for ACTIVITY_1 is missing in Storage.
    expect(
      await recomputeConsentedUserLoad(env.db, storage, USER_ID, { onMissingStream: (m) => missing.push(m) }),
    ).toBe(false);
    expect(missing).toEqual([{ userId: USER_ID, activityId: ACTIVITY_1, revision: REV_A }]);
    // ACTIVITY_1 kept its stale load, ACTIVITY_2 still refreshed, and the recompute stays queued from 2026-12-08.
    expect(env.activities.get(ACTIVITY_1)!.load!.loadValue).toBeCloseTo(initialLoad.load);
    expect(env.getDaily().find((d) => d.date === '2026-12-09')!.load).toBeCloseTo(100);
    expect(env.getRecompute()).toMatchObject({ fromDate: '2026-12-08' });
    expect(env.getRecompute()!.requestedAt).not.toBe('2026-12-10T12:00:00.000001Z');

    // Restore the missing stream object in Storage: next run repairs load + series and clears the request.
    objects.set(streamObjectPath(USER_ID, ACTIVITY_1, REV_A), gzipStream(145));
    expect(
      await recomputeConsentedUserLoad(env.db, storage, USER_ID, { onMissingStream: (m) => missing.push(m) }),
    ).toBe(true);
    expect(missing).toHaveLength(1);
    const repairedLoad = sessionLoad(
      { sport: 'run', durationS: 1800, stream: streamWithHr(145) },
      { lthr: 170, hrRest: 50 },
    )!.load;
    expect(repairedLoad).toBeLessThan(initialLoad.load);
    expect(env.activities.get(ACTIVITY_1)!.load!.loadValue).toBeCloseTo(repairedLoad);
    expect(env.getDaily().find((d) => d.date === '2026-12-08')!.load).toBeCloseTo(repairedLoad);
    expect(env.getRecompute()).toBeUndefined();
  });

  it('does not treat a superseded revision missing from Storage as a missing-object fault', async () => {
    const env = createFakeEnv({
      activities: [
        {
          id: ACTIVITY_1,
          sport: 'run',
          localDate: '2026-12-08',
          durationS: 1800,
          avgHeartRate: null,
          rpe: null,
          version: 1,
          deleted: false,
          revision: REV_A,
        },
      ],
      lthr: 170,
      hrRest: 50,
      today: '2026-12-10',
      recompute: { fromDate: '2026-12-08', requestedAt: '2026-12-10T12:00:00.000001Z' },
    });

    // REV_A is gone from Storage because REV_B already replaced it before Storage.open finished.
    const objects = new Map<string, Buffer>([[streamObjectPath(USER_ID, ACTIVITY_1, REV_B), gzipStream(160)]]);
    const missing: MissingStream[] = [];
    const storage = memoryStorage(objects, (path) => {
      if (path === streamObjectPath(USER_ID, ACTIVITY_1, REV_A)) env.commitReplacementUpload(ACTIVITY_1, REV_B, 160);
    });

    expect(
      await recomputeConsentedUserLoad(env.db, storage, USER_ID, { onMissingStream: (m) => missing.push(m) }),
    ).toBe(true);
    expect(missing).toEqual([]);
    expect(env.activities.get(ACTIVITY_1)!.load!.streamRevision).toBe(REV_B);
  });
});
