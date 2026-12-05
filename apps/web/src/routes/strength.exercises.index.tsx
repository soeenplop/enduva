import type { ExerciseSummary } from '@enduva/api-client';
import { ExerciseEquipment, ExerciseMuscle } from '@enduva/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box, LoadError, useAccountGuard } from '../activities/ui';
import { controlClass, primaryButton, secondaryButton, selectControl } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { ExerciseForm } from '../strength/ExerciseForm';
import { equipmentName, keysOf, muscleName } from '../strength/labels';
import { exercisePagesQuery, type ExerciseFilters } from '../strength/queries';
import { StrengthTabs } from '../strength/StrengthTabs';
import { CustomBadge } from '../strength/ui';

const validateSearch = (search: Record<string, unknown>): ExerciseFilters => {
  const q = typeof search['q'] === 'string' ? search['q'].trim().slice(0, 100) : '';
  const muscle = ExerciseMuscle.safeParse(search['muscle']);
  const equipment = ExerciseEquipment.safeParse(search['equipment']);
  return {
    ...(q !== '' && { q }),
    ...(muscle.success && { muscle: muscle.data }),
    ...(equipment.success && { equipment: equipment.data }),
  };
};

export const Route = createFileRoute('/strength/exercises/')({
  validateSearch,
  head: () => ({ meta: [{ title: `${m.exercises_title()} · ${m.meta_title()}` }] }),
  component: ExercisesPage,
});

/** The exercise browser (task 2.4): the library and the user's own exercises, searchable in de/en and filtered. */
function ExercisesPage() {
  const { userId } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader
        id="exercises-title"
        title={m.exercises_title()}
        subtitle={m.exercises_subtitle()}
        actions={
          !creating && (
            <button type="button" className={`${primaryButton} min-h-11 gap-2`} onClick={() => setCreating(true)}>
              <Icon name="add" size={18} />
              {m.exercise_new()}
            </button>
          )
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <StrengthTabs />
        {creating && (
          <ExerciseForm
            userId={userId}
            locale={getLocale()}
            onCancel={() => setCreating(false)}
            onSaved={(exercise) =>
              void navigate({ to: '/strength/exercises/$exerciseId', params: { exerciseId: exercise.id } })
            }
          />
        )}
        <SearchBar key={JSON.stringify(search)} search={search} />
        <Results userId={userId} search={search} />
      </div>
    </>
  );
}

function SearchBar({ search }: Readonly<{ search: ExerciseFilters }>) {
  const navigate = useNavigate();
  const apply = (form: HTMLFormElement) => {
    const data = new FormData(form);
    void navigate({ to: '/strength/exercises', search: validateSearch(Object.fromEntries(data)), replace: true });
  };
  return (
    <form
      role="search"
      aria-label={m.exercises_search_label()}
      className={`${box} flex flex-wrap items-end gap-3 p-4`}
      onSubmit={(event) => {
        event.preventDefault();
        apply(event.currentTarget);
      }}
    >
      <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
        {m.exercises_search()}
        <input type="search" name="q" defaultValue={search.q ?? ''} className={controlClass} />
      </label>
      <label className="flex flex-col gap-1 text-small font-semibold">
        {m.exercises_muscle()}
        <select
          name="muscle"
          defaultValue={search.muscle ?? ''}
          className={selectControl}
          onChange={(event) => event.currentTarget.form && apply(event.currentTarget.form)}
        >
          <option value="">{m.exercises_all()}</option>
          {keysOf(muscleName).map((muscle) => (
            <option key={muscle} value={muscle}>
              {muscleName[muscle]()}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-small font-semibold">
        {m.exercise_equipment()}
        <select
          name="equipment"
          defaultValue={search.equipment ?? ''}
          className={selectControl}
          onChange={(event) => event.currentTarget.form && apply(event.currentTarget.form)}
        >
          <option value="">{m.exercises_all()}</option>
          {keysOf(equipmentName).map((equipment) => (
            <option key={equipment} value={equipment}>
              {equipmentName[equipment]()}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={`${secondaryButton} h-11`}>
        {m.exercises_search_submit()}
      </button>
    </form>
  );
}

function Results({ userId, search }: Readonly<{ userId: string; search: ExerciseFilters }>) {
  const query = useInfiniteQuery(exercisePagesQuery(userId, getLocale(), search));
  const pages = query.data?.pages ?? [];
  useAccountGuard(pages, '/strength/exercises');
  if (query.isError) return <LoadError onRetry={() => void query.refetch()} />;
  if (query.isPending) return <p className="text-muted">{m.strength_loading()}</p>;
  const items = pages.flatMap((page) => (typeof page === 'object' && page !== null ? page.items : []));
  return (
    <section aria-label={m.exercises_list_label()} className="flex flex-col gap-2">
      {items.length === 0 ? (
        <p className={`${box} p-4 text-muted`}>{m.exercises_empty()}</p>
      ) : (
        <ul className={`${box} divide-y divide-border`}>
          {items.map((exercise) => (
            <ExerciseRow key={exercise.id} exercise={exercise} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          className={`${secondaryButton} self-center`}
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {m.strength_more()}
        </button>
      )}
    </section>
  );
}

function ExerciseRow({ exercise }: Readonly<{ exercise: ExerciseSummary }>) {
  const muscles = exercise.primaryMuscles.map((muscle) => muscleName[muscle]()).join(', ');
  return (
    <li>
      <Link
        to="/strength/exercises/$exerciseId"
        params={{ exerciseId: exercise.id }}
        className="flex min-h-14 items-center justify-between gap-4 px-4 py-2 hover:bg-surface-muted"
      >
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{exercise.name}</span>
          <span className="truncate text-small text-muted">
            {[equipmentName[exercise.equipment](), muscles].filter(Boolean).join(' · ')}
          </span>
        </span>
        {exercise.custom && <CustomBadge />}
      </Link>
    </li>
  );
}
