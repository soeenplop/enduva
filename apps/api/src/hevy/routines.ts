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
import { mapRoutine } from './mapping.js';
import { hevyTemplates, knownExercise, resolveExercise, type TemplateLookup } from './sync.js';

/** Every routine of the user in Hevy, page by page to the last. */
export async function fetchRoutines(api: HevyApi): Promise<HevyRoutine[]> {
  const routines: HevyRoutine[] = [];
  for (let page = 1; ; page++) {
    const result = await api.routines(page).catch((error: unknown) => {
      // Hevy answers 404 for a page past the last, which an empty list can be.
      if (error instanceof HevyApiError && error.kind === 'not_found') return { routines: [], page_count: 0 };
      throw error;
    });
    routines.push(...result.routines);
    if (page >= result.page_count) break;
  }
  return routines;
}

/**
 * The Hevy templates of the exercises in `routines` that map to no Enduva exercise yet (`knownExercise`), so a custom
 * exercise has to be made from them. Read in a short transaction of the user's, without the import's locks.
 */
export async function unknownTemplates(tx: Transaction, routines: readonly HevyRoutine[]): Promise<string[]> {
  const titles = new Map<string, string>();
  for (const exercise of routines.flatMap((routine) => mapRoutine(routine).exercises))
    if (!titles.has(exercise.templateId)) titles.set(exercise.templateId, exercise.title);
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
  const { rows } = await tx.execute<{ routine_id: string; current: boolean; live: boolean; edited: boolean }>(
    sql`select m.routine_id, m.hevy_updated_at >= ${routine.updated_at}::timestamptz as current,
               r.id is not null as live, coalesce(r.version <> m.routine_version, false) as edited
        from app.hevy_routines m
        left join app.routines r on r.id = m.routine_id and r.deleted_at is null
        where m.hevy_routine_id = ${routine.id}`,
  );
  const known = rows[0];
  if (known?.current === true) return { outcome: 'unchanged', dropped: [] };
  if (known !== undefined && !known.live) return { outcome: 'deleted', dropped: [] };
  if (known?.edited === true) return { outcome: 'edited', dropped: [] };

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
