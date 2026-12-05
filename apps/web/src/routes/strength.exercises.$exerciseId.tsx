import type { Exercise } from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { card, secondaryButton } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { equipmentName, exerciseTypeName, forceName, mechanicName, muscleName } from '../strength/labels';
import { exerciseQuery } from '../strength/queries';
import { CustomBadge } from '../strength/ui';

export const Route = createFileRoute('/strength/exercises/$exerciseId')({
  head: () => ({ meta: [{ title: `${m.exercise_detail_title()} · ${m.meta_title()}` }] }),
  component: ExercisePage,
});

const back = (
  <Link to="/strength/exercises" className={`${secondaryButton} min-h-11 gap-2`}>
    <Icon name="arrowBack" size={18} />
    {m.exercises_back()}
  </Link>
);

/** One exercise: how it is logged, its muscles, aliases and instructions. */
function ExercisePage() {
  const { userId } = Route.useRouteContext();
  const { exerciseId } = Route.useParams();
  const query = useQuery(exerciseQuery(userId, getLocale(), exerciseId));
  useAccountGuard([query.data], `/strength/exercises/${exerciseId}`);
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.strength_loading()}</p>;
  const exercise = query.data;
  if (exercise === 'not_found' || exercise === null || exercise === 'account_changed')
    return (
      <>
        <PageHeader id="exercise-title" title={m.exercise_not_found()} actions={back} />
        <p className={`${box} p-4 text-muted`}>{m.exercise_not_found_body()}</p>
      </>
    );
  return (
    <>
      <PageHeader
        id="exercise-title"
        title={exercise.name}
        subtitle={exerciseTypeName[exercise.type]()}
        actions={back}
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <Facts exercise={exercise} />
      </div>
    </>
  );
}

function Facts({ exercise }: Readonly<{ exercise: Exercise }>) {
  const muscles = (list: readonly Exercise['primaryMuscles'][number][]) =>
    list.length === 0 ? '—' : list.map((muscle) => muscleName[muscle]()).join(', ');
  const rows: [string, string][] = [
    [m.exercise_equipment(), equipmentName[exercise.equipment]()],
    [m.exercise_primary_muscles(), muscles(exercise.primaryMuscles)],
    [m.exercise_secondary_muscles(), muscles(exercise.secondaryMuscles)],
    [m.exercise_mechanic(), exercise.mechanic === null ? '—' : mechanicName[exercise.mechanic]()],
    [m.exercise_force(), exercise.force === null ? '—' : forceName[exercise.force]()],
  ];
  return (
    <>
      <section aria-labelledby="exercise-facts-title" className={`${card} flex flex-col gap-3`}>
        <div className="flex items-center justify-between gap-4">
          <h2 id="exercise-facts-title" className="text-lead font-bold">
            {m.exercise_facts()}
          </h2>
          {exercise.custom && <CustomBadge />}
        </div>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-small font-semibold text-muted">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {exercise.aliases.length > 0 && (
          <p className="text-small text-muted">{m.exercise_aliases({ aliases: exercise.aliases.join(', ') })}</p>
        )}
      </section>
      {exercise.instructions.length > 0 && (
        <section aria-labelledby="exercise-instructions-title" className={`${card} flex flex-col gap-3`}>
          <h2 id="exercise-instructions-title" className="text-lead font-bold">
            {m.exercise_instructions()}
          </h2>
          <ol className="flex list-decimal flex-col gap-2 pl-6">
            {exercise.instructions.map((step, index) => (
              // Steps are plain text in a fixed order.
              // oxlint-disable-next-line react/no-array-index-key
              <li key={index}>{step}</li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
