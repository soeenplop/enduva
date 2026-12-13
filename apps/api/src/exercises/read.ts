// Reads of the exercise library (task 2.1), shared by its endpoints and the coach's tools (#629).
import type { Exercise } from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

/** The locale of the names: the requested one, else the profile's, else English. */
export const localeOf = (requested: string | undefined) =>
  sql`coalesce(${requested ?? null}::text, (select p.locale from app.profiles p where p.user_id = app.current_user_id()), 'en')`;

/**
 * Selects one JSON object per exercise as `row`, in the shape of `Exercise`: the translation in `locale`, else
 * English, else any. Callers append `where`/`order by`. Row-level security limits `app.exercises` to the library and
 * the user's own custom exercises.
 */
export const selectExercises = (locale: SQL) => sql`select jsonb_build_object(
    'id', e.id, 'custom', e.owner_user_id is not null, 'locale', t.locale, 'name', t.name,
    'type', e.type, 'equipment', e.equipment, 'primaryMuscles', to_jsonb(e.primary_muscles),
    'secondaryMuscles', to_jsonb(e.secondary_muscles), 'mechanic', e.mechanic, 'force', e.force,
    'aliases', to_jsonb(t.aliases),
    'instructions', to_jsonb(case when cardinality(t.instructions) > 0 then t.instructions else
      coalesce((select en.instructions from app.exercise_translations en
                where en.exercise_id = e.id and en.locale = 'en'), '{}') end)) as row
  from app.exercises e
  cross join lateral (
    select * from app.exercise_translations t where t.exercise_id = e.id
    order by t.locale = ${locale} desc, t.locale = 'en' desc, t.locale limit 1
  ) t`;

/** `%`, `_` and `\` match themselves in the ILIKE pattern. */
const containsPattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Over `selectExercises`: a name or alias of the exercise, in any language, contains `text`. */
export function nameContains(text: string): SQL {
  const pattern = containsPattern(text);
  return sql`exists (select from app.exercise_translations s where s.exercise_id = e.id
    and (s.name ilike ${pattern} or exists (select from unnest(s.aliases) a where a ilike ${pattern})))`;
}

/** The names of the exercises with `ids`, in `locale` if there is one; a deleted exercise has none. */
export async function exerciseNames(
  tx: Transaction,
  ids: readonly string[],
  locale: 'de' | 'en',
): Promise<Map<string, string>> {
  const { rows } = await tx.execute<{ row: Exercise }>(
    sql`${selectExercises(sql`${locale}::text`)}
        where e.id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`,
  );
  return new Map(rows.map(({ row }) => [row.id, row.name]));
}
