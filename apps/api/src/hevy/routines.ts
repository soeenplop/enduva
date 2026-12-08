// Hevy routine import (#487): the user's Hevy routines become Enduva routines, on request. Each Hevy routine is matched
// by its id (app.hevy_routines), so importing again updates instead of duplicating. The mapping remembers the routine
// version the import wrote: a routine whose version moved on was edited in Enduva and is left alone, like one the user
// deleted. Exercises map through the workout import's table and rules (resolveExercise). Everything Hevy has to answer
// is fetched before the write, so the locked write transaction never waits for Hevy.
import { randomUUID } from 'node:crypto';

import { type HevyRoutineDrop, type HevyRoutineImport, RoutineData } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { sql } from 'drizzle-orm';

import { type HevyApi, HevyApiError, type HevyExerciseTemplate, type HevyRoutine } from './hevy-api.js';
import { ProblemException } from '../problem/problem.js';
import { mapRoutine } from './mapping.js';
import { hevyTemplates, knownExercise, resolveExercise, type TemplateLookup } from './sync.js';

/** The most routine pages (10 routines each) one import reads; more fails with `hevy_routine_limit`. */
export const HEVY_ROUTINE_MAX_PAGES = 100;

/** Hevy's routine pages don't add up: a page other than the one asked for, a changing page count or a repeat. */
const brokenPagination = () => new HevyApiError('unavailable', undefined);

/**
 * Every routine of the user in Hevy, page by page to the last, checked as it goes: each answer must be the page asked
 * for, with the page count of the first, routines unless it is the last, and no routine seen before, else the import
 * fails (`hevy_unavailable`). More
 * than `HEVY_ROUTINE_MAX_PAGES` pages fail with `hevy_routine_limit` before the first page past it is read. Either
 * way nothing has been written yet.
 */
export async function fetchRoutines(api: HevyApi): Promise<HevyRoutine[]> {
  const routines: HevyRoutine[] = [];
  const seen = new Set<string>();
  let pageCount: number | undefined;
  for (let page = 1; ; page++) {
    const result = await api.routines(page).catch((error: unknown) => {
      // Hevy answers 404 for a page past the last, which an empty list can be.
      if (error instanceof HevyApiError && error.kind === 'not_found') return undefined;
      throw error;
    });
    if (result === undefined) {
      // Past the last page: only where page 1 said there is none, or on page 1 of an empty list.
      if (pageCount !== undefined && page <= pageCount) throw brokenPagination();
      return routines;
    }
    if (result.page !== page || (pageCount !== undefined && result.page_count !== pageCount)) throw brokenPagination();
    pageCount = result.page_count;
    if (pageCount > HEVY_ROUTINE_MAX_PAGES) throw new ProblemException('hevy_routine_limit');
    // Only the last page may be short, and only an empty list has an empty first page.
    if (result.routines.length === 0 && page < pageCount) throw brokenPagination();
    for (const routine of result.routines) {
      if (seen.has(routine.id)) throw brokenPagination();
      seen.add(routine.id);
      routines.push(routine);
    }
    if (page >= pageCount) return routines;
  }
}

/**
 * The Hevy templates of the exercises in `routines` that map to no Enduva exercise yet (`knownExercise`), so a custom
 * exercise has to be made from them, in the routines the write won't skip. Read in a short transaction of the user's,
 * without the import's locks; the write checks each routine again under them.
 */
export async function unknownTemplates(tx: Transaction, routines: readonly HevyRoutine[]): Promise<string[]> {
  const titles = new Map<string, string>();
  for (const routine of routines) {
    // Only routines the write will create or update: a skipped one's template must not fail the import.
    if (skipped(await mappingOf(tx, routine)) !== undefined) continue;
    for (const exercise of mapRoutine(routine).exercises)
      if (!titles.has(exercise.templateId)) titles.set(exercise.templateId, exercise.title);
  }
  const unknown: string[] = [];
  for (const [templateId, title] of titles)
    if ((await knownExercise(tx, templateId, title)) === undefined) unknown.push(templateId);
  return unknown;
}

/** Hevy's templates for `templateIds`, one request each, with no database connection held. */
export async function fetchTemplates(
  api: HevyApi,
  templateIds: readonly string[],
): Promise<Map<string, HevyExerciseTemplate | undefined>> {
  const lookup = hevyTemplates(api);
  const templates = new Map<string, HevyExerciseTemplate | undefined>();
  for (const templateId of templateIds) templates.set(templateId, await lookup(templateId));
  return templates;
}

type Outcome = 'created' | 'updated' | 'unchanged' | 'edited' | 'deleted';

interface Mapping {
  readonly routine_id: string;
  readonly current: boolean;
  readonly live: boolean;
  readonly edited: boolean;
}

/** What an earlier import made of `routine`, if any. */
async function mappingOf(tx: Transaction, routine: HevyRoutine): Promise<Mapping | undefined> {
  const { rows } = await tx.execute<Mapping & Record<string, unknown>>(
    sql`select m.routine_id, m.hevy_updated_at >= ${routine.updated_at}::timestamptz as current,
               r.id is not null as live, coalesce(r.version <> m.routine_version, false) as edited
        from app.hevy_routines m
        left join app.routines r on r.id = m.routine_id and r.deleted_at is null
        where m.hevy_routine_id = ${routine.id}`,
  );
  return rows[0];
}

/** Why the import leaves a mapped routine alone: unchanged in Hevy, or deleted or edited in Enduva. */
function skipped(known: Mapping | undefined): 'unchanged' | 'deleted' | 'edited' | undefined {
  if (known === undefined) return undefined;
  if (known.current) return 'unchanged';
  if (!known.live) return 'deleted';
  return known.edited ? 'edited' : undefined;
}

/**
 * Imports `routines` in one transaction of the user, with the templates fetched before (`fetchTemplates`); no Hevy
 * request. A template missing there (an exercise unmapped since) makes a custom exercise from the title alone.
 */
export async function importRoutines(
  tx: Transaction,
  templates: ReadonlyMap<string, HevyExerciseTemplate | undefined>,
  routines: readonly HevyRoutine[],
): Promise<HevyRoutineImport> {
  // The writer lock first, like every synced writer.
  await tx.execute(sql`select app.sync_begin()`);
  const summary: HevyRoutineImport = { created: 0, updated: 0, unchanged: 0, skipped: [], dropped: [] };
  const exercises = new Map<string, string>();
  const lookup = (templateId: string) => Promise.resolve(templates.get(templateId));
  for (const routine of routines) {
    const { outcome, dropped } = await importRoutine(tx, lookup, routine, exercises);
    const name = routine.title?.trim() || 'Hevy';
    if (outcome === 'edited' || outcome === 'deleted') summary.skipped.push({ name, reason: outcome });
    else summary[outcome]++;
    if (dropped.length > 0) summary.dropped.push({ name, features: [...dropped] });
  }
  return summary;
}

async function importRoutine(
  tx: Transaction,
  templates: TemplateLookup,
  routine: HevyRoutine,
  exercises: Map<string, string>,
): Promise<{ outcome: Outcome; dropped: readonly HevyRoutineDrop[] }> {
  const known = await mappingOf(tx, routine);
  const skip = skipped(known);
  if (skip !== undefined) return { outcome: skip, dropped: [] };

  const mapped = mapRoutine(routine);
  const routineExercises = [];
  for (const { templateId, title, ...exercise } of mapped.exercises)
    routineExercises.push({
      exerciseId: await resolveExercise(tx, templates, templateId, title, exercises),
      ...exercise,
    });
  // The editor's own validation: what the import writes is a routine any client can open.
  const data = RoutineData.parse({ name: mapped.name, notes: mapped.notes, exercises: routineExercises });
  const json = JSON.stringify(data.exercises);

  let version: string;
  if (known === undefined) {
    const routineId = randomUUID();
    // New routines go after the user's others, in Hevy's order.
    const { rows: inserted } = await tx.execute<{ version: string }>(
      sql`insert into app.routines (id, user_id, name, notes, sort_order, exercises)
          select ${routineId}, app.current_user_id(), ${data.name}, ${data.notes},
                 coalesce((select max(sort_order) + 1 from app.routines where deleted_at is null), 0), ${json}::jsonb
          returning version::text`,
    );
    version = inserted[0]!.version;
    // A plain insert: should a concurrent import have mapped the routine meanwhile, its primary key fails this one.
    await tx.execute(
      sql`insert into app.hevy_routines (user_id, hevy_routine_id, routine_id, routine_version, hevy_updated_at)
          values (app.current_user_id(), ${routine.id}, ${routineId}, ${version}::bigint,
                  ${routine.updated_at}::timestamptz)`,
    );
  } else {
    // The folder and the place in the list stay the user's.
    const { rows: updated } = await tx.execute<{ version: string }>(
      sql`update app.routines set name = ${data.name}, notes = ${data.notes}, exercises = ${json}::jsonb
          where id = ${known.routine_id} returning version::text`,
    );
    version = updated[0]!.version;
    await tx.execute(
      sql`update app.hevy_routines set routine_version = ${version}::bigint,
            hevy_updated_at = ${routine.updated_at}::timestamptz
          where hevy_routine_id = ${routine.id}`,
    );
  }
  return { outcome: known === undefined ? 'created' : 'updated', dropped: mapped.dropped };
}
