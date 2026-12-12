import type { Routine, RoutineFolder } from '@enduva/api-client';
import { RoutineData, workoutSetKinds } from '@enduva/contracts';
import { useInfiniteQuery, useQueries, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { box } from '../activities/ui';
import {
  card,
  controlClass,
  Field,
  primaryButton,
  secondaryButton,
  selectControl,
  useHydrated,
} from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { exercisePagesQuery, exerciseQuery, leaveOnSessionError, routineQuery, settle } from './queries';
import {
  applyProgression,
  type Draft,
  type DraftExercise,
  emptyDraft,
  fromRoutine,
  inSuperset,
  linkedToNext,
  linkWithNext,
  matchProgression,
  move,
  newExercise,
  newSet,
  toRoutineData,
} from './routine-draft';
import { getProgression, removeRoutine, saveRoutine } from './routines.functions';
import { setKindName } from './labels';
import { dangerButton } from './ui';

const small = `${controlClass} w-20`;
const iconButton =
  'inline-flex size-11 items-center justify-center rounded-md border border-border hover:bg-surface-muted';

type Status =
  | 'idle'
  | 'pending'
  | 'saved'
  | 'failed'
  | 'invalid'
  | 'conflict'
  | 'progression_failed'
  | 'progression_consent'
  | { readonly progressed: number };

/**
 * The routine editor (task 2.4c): name, folder, notes and the exercises in order, each with rest, target sets and an
 * optional superset link to the next one. Exercises reorder by drag and drop or, from the handle, with the arrow keys.
 * Saving sends the version the editor started from; a `412` offers the latest version or overwriting it.
 */
export function RoutineEditor({
  userId,
  routine,
  folders,
}: Readonly<{ userId: string; routine: Routine | null; folders: RoutineFolder[] }>) {
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => (routine === null ? emptyDraft(null) : fromRoutine(routine)));
  /** The draft as last rendered, for work that finishes after an await (edits made meanwhile included). */
  const latestDraft = useRef(draft);
  // Progression is returned in saved routine order, even after the draft rows move.
  const savedDraft = useRef(draft);
  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);
  const [version, setVersion] = useState(routine?.version);
  const [status, setStatus] = useState<Status>('idle');
  const [announcement, setAnnouncement] = useState('');
  const dragged = useRef<number | null>(null);

  const locale = getLocale();
  const ids = [...new Set(draft.exercises.map((e) => e.exerciseId))];
  const details = useQueries({ queries: ids.map((id) => exerciseQuery(userId, locale, id)) });
  const names = new Map(
    ids.map((id, i) => {
      const data = details[i]?.data;
      return [id, typeof data === 'object' && data !== null ? data.name : m.routine_exercise_unknown()];
    }),
  );
  const nameOf = (exercise: DraftExercise) => names.get(exercise.exerciseId) ?? '';

  const edit = (change: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change }));
    setStatus((current) => (current === 'saved' ? 'idle' : current));
  };
  const editExercise = (key: string, change: (exercise: DraftExercise) => DraftExercise) =>
    edit({ exercises: draft.exercises.map((e) => (e.key === key ? change(e) : e)) });
  const reorder = (from: number, to: number) => {
    const exercise = draft.exercises[from];
    if (exercise === undefined || to < 0 || to >= draft.exercises.length) return;
    edit({ exercises: move(draft.exercises, from, to) });
    setAnnouncement(
      m.routine_moved({ name: nameOf(exercise), position: String(to + 1), count: String(draft.exercises.length) }),
    );
  };

  async function save(ifVersion = version) {
    const data = RoutineData.safeParse(toRoutineData(draft));
    if (!data.success) return setStatus('invalid');
    setStatus('pending');
    const id = routine?.id;
    const result = await settle(
      saveRoutine({ data: { userId, routine: data.data, ...(id !== undefined && { id, version: ifVersion }) } }),
    );
    if (!result.ok) {
      if (leaveOnSessionError(result.error, `/strength/routines/${id ?? 'new'}`)) return;
      return setStatus(result.error === 'conflict' || result.error === 'invalid' ? result.error : 'failed');
    }
    queryClient.setQueryData(routineQuery(userId, result.data.id).queryKey, result.data);
    void queryClient.invalidateQueries({ queryKey: ['routines', userId, 'overview'] });
    savedDraft.current = draft;
    setVersion(result.data.version);
    setStatus('saved');
    if (id === undefined)
      await navigate({ to: '/strength/routines/$routineId', params: { routineId: result.data.id }, replace: true });
  }

  /**
   * Writes the double-progression suggestions from the last workouts into the draft (task 2.11); saving is up to the
   * user. The editor stays usable while they load, so they go into the draft as it is then, keeping edits made meanwhile,
   * matched to the saved exercise occurrences by their stable draft keys.
   */
  async function suggestProgression() {
    if (routine === null) return;
    const saved = savedDraft.current;
    setStatus('pending');
    const result = await settle(getProgression({ data: { userId, id: routine.id } }));
    if (!result.ok) {
      if (leaveOnSessionError(result.error, `/strength/routines/${routine.id}`)) return;
      return setStatus(result.error === 'consent_required' ? 'progression_consent' : 'progression_failed');
    }
    const byKey = matchProgression(saved, result.data.items);
    setDraft((current) => applyProgression(current, byKey).draft);
    setStatus({ progressed: applyProgression(latestDraft.current, byKey).changed });
  }

  /** After a conflict: load the latest version (dropping the edits) or save the edits over it. */
  async function resolve(choice: 'reload' | 'overwrite') {
    if (routine === null) return;
    const latest = await queryClient
      .fetchQuery({ ...routineQuery(userId, routine.id), staleTime: 0 })
      .catch(() => undefined);
    if (typeof latest !== 'object' || latest === null) return setStatus('failed');
    // The latest version becomes the editor's only once the reload is shown or the overwrite saved (save sets it).
    if (choice === 'overwrite') return save(latest.version);
    setVersion(latest.version);
    const reloaded = fromRoutine(latest);
    savedDraft.current = reloaded;
    setDraft(reloaded);
    setStatus('idle');
  }

  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="routine-basics-title" className={`${card} flex flex-col gap-4`}>
        <h2 id="routine-basics-title" className="sr-only">
          {m.routine_basics()}
        </h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={m.routine_name()}
            value={draft.name}
            maxLength={100}
            onChange={(event) => edit({ name: event.currentTarget.value })}
          />
          <Field
            label={m.routine_folder()}
            control={(id) => (
              <select
                id={id}
                className={selectControl}
                value={draft.folderId ?? ''}
                onChange={(event) => edit({ folderId: event.currentTarget.value || null })}
              >
                <option value="">{m.routines_unfiled()}</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
            )}
          />
        </div>
        <Field
          label={m.routine_notes()}
          control={(id) => (
            <textarea
              id={id}
              rows={2}
              maxLength={4000}
              className={`${controlClass} h-auto py-2`}
              value={draft.notes}
              onChange={(event) => edit({ notes: event.currentTarget.value })}
            />
          )}
        />
      </section>

      <p id="routine-reorder-hint" className="sr-only">
        {m.routine_reorder_hint()}
      </p>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <ol aria-label={m.routine_exercises()} className="flex flex-col gap-3">
        {draft.exercises.map((exercise, index) => {
          const superset = inSuperset(draft.exercises, index);
          const name = nameOf(exercise);
          const onHandleKey = (event: KeyboardEvent) => {
            const to = { ArrowUp: index - 1, ArrowDown: index + 1 }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            reorder(index, to);
          };
          return (
            <li
              key={exercise.key}
              aria-label={name}
              className={`${box} flex flex-col gap-3 p-4 ${superset ? 'border-l-4 border-l-secondary' : ''}`}
              onDragOver={(event) => event.preventDefault()}
              onDrop={(event) => {
                event.preventDefault();
                if (dragged.current !== null) reorder(dragged.current, index);
                dragged.current = null;
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  draggable
                  aria-label={m.routine_reorder({ name })}
                  aria-describedby="routine-reorder-hint"
                  className={`${iconButton} cursor-grab`}
                  onDragStart={(event) => {
                    dragged.current = index;
                    event.dataTransfer.effectAllowed = 'move';
                  }}
                  onKeyDown={onHandleKey}
                >
                  <span aria-hidden="true">⠿</span>
                </button>
                <h3 className="min-w-0 flex-1 truncate font-bold">{name}</h3>
                {superset && (
                  <span className="text-caption font-semibold text-secondary uppercase">{m.routine_superset()}</span>
                )}
                <button
                  type="button"
                  className={iconButton}
                  aria-label={m.routine_move_up({ name })}
                  disabled={index === 0}
                  onClick={() => reorder(index, index - 1)}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={m.routine_move_down({ name })}
                  disabled={index === draft.exercises.length - 1}
                  onClick={() => reorder(index, index + 1)}
                >
                  <span aria-hidden="true">↓</span>
                </button>
                <button
                  type="button"
                  className="px-2 text-small font-semibold text-danger"
                  onClick={() => edit({ exercises: draft.exercises.filter((e) => e.key !== exercise.key) })}
                >
                  {m.routine_remove_exercise()}
                </button>
              </div>
              <ExerciseSets
                exercise={exercise}
                name={name}
                isLast={index === draft.exercises.length - 1}
                linked={linkedToNext(draft.exercises, index)}
                onLink={(on) => edit({ exercises: linkWithNext(draft.exercises, index, on) })}
                onChange={(change) => editExercise(exercise.key, change)}
              />
            </li>
          );
        })}
      </ol>
      <AddExercise userId={userId} onAdd={(id) => edit({ exercises: [...draft.exercises, newExercise(id)] })} />

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryButton}
          disabled={!hydrated || status === 'pending'}
          onClick={() => void save()}
        >
          {m.strength_save()}
        </button>
        {routine !== null && (
          <button
            type="button"
            className={secondaryButton}
            disabled={!hydrated || status === 'pending'}
            onClick={() => void suggestProgression()}
          >
            {m.routine_progression()}
          </button>
        )}
        {typeof status === 'object' && (
          <p role="status" className="text-muted">
            {status.progressed === 0
              ? m.routine_progression_none()
              : m.routine_progression_applied({ count: String(status.progressed) })}
          </p>
        )}
        {status === 'saved' && (
          <p role="status" className="text-success">
            {m.routine_saved()}
          </p>
        )}
        {status === 'invalid' && (
          <p role="alert" className="text-danger">
            {m.routine_invalid()}
          </p>
        )}
        {status === 'progression_failed' && (
          <p role="alert" className="text-danger">
            {m.routine_progression_error()}
          </p>
        )}
        {status === 'progression_consent' && (
          <p role="alert" className="text-danger">
            {m.routine_progression_consent()}
          </p>
        )}
        {status === 'failed' && (
          <p role="alert" className="text-danger">
            {m.strength_save_error()}
          </p>
        )}
      </div>
      {status === 'conflict' && (
        <div role="alert" className={`${box} flex flex-col gap-3 border-warning p-4`}>
          <p>{m.routine_conflict()}</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className={secondaryButton} onClick={() => void resolve('reload')}>
              {m.routine_conflict_reload()}
            </button>
            <button type="button" className={primaryButton} onClick={() => void resolve('overwrite')}>
              {m.routine_conflict_overwrite()}
            </button>
          </div>
        </div>
      )}
      {routine !== null && version !== undefined && (
        <DeleteRoutine userId={userId} id={routine.id} version={version} onConflict={() => setStatus('conflict')} />
      )}
    </div>
  );
}

function ExerciseSets({
  exercise,
  name,
  isLast,
  linked,
  onLink,
  onChange,
}: Readonly<{
  exercise: DraftExercise;
  name: string;
  isLast: boolean;
  linked: boolean;
  onLink: (on: boolean) => void;
  onChange: (change: (exercise: DraftExercise) => DraftExercise) => void;
}>) {
  const setField = (key: string, field: 'kind' | 'reps' | 'repsMax' | 'weightKg', value: string) =>
    onChange((e) => ({ ...e, sets: e.sets.map((s) => (s.key === key ? { ...s, [field]: value } : s)) }));
  return (
    <>
      <table className="w-full text-small">
        <caption className="sr-only">{m.routine_sets_of({ name })}</caption>
        <thead>
          <tr className="text-left text-muted">
            <th className="w-10 font-semibold">{m.routine_set()}</th>
            <th className="font-semibold">{m.routine_set_kind()}</th>
            <th className="font-semibold">{m.routine_reps()}</th>
            <th className="font-semibold">{m.routine_reps_max()}</th>
            <th className="font-semibold">{m.routine_weight()}</th>
            <th>
              <span className="sr-only">{m.routine_remove_set()}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {exercise.sets.map((set, index) => {
            const label = (what: string) => `${m.routine_set()} ${index + 1}: ${what}`;
            return (
              <tr key={set.key}>
                <td>{index + 1}</td>
                <td>
                  <select
                    aria-label={label(m.routine_set_kind())}
                    className={`${selectControl} w-32`}
                    value={set.kind}
                    onChange={(event) => setField(set.key, 'kind', event.currentTarget.value)}
                  >
                    {workoutSetKinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {setKindName[kind]()}
                      </option>
                    ))}
                  </select>
                </td>
                {(['reps', 'repsMax', 'weightKg'] as const).map((field) => (
                  <td key={field}>
                    <input
                      aria-label={label(
                        { reps: m.routine_reps(), repsMax: m.routine_reps_max(), weightKg: m.routine_weight() }[field],
                      )}
                      inputMode={field === 'weightKg' ? 'decimal' : 'numeric'}
                      className={small}
                      value={set[field]}
                      onChange={(event) => setField(set.key, field, event.currentTarget.value)}
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    aria-label={label(m.routine_remove_set())}
                    className="px-2 text-danger"
                    onClick={() => onChange((e) => ({ ...e, sets: e.sets.filter((s) => s.key !== set.key) }))}
                  >
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-wrap items-end gap-4">
        <button
          type="button"
          className={secondaryButton}
          onClick={() => onChange((e) => ({ ...e, sets: [...e.sets, newSet(e.sets.at(-1))] }))}
        >
          {m.routine_add_set()}
        </button>
        <label className="flex flex-col gap-1 text-small font-semibold">
          {m.routine_rest()}
          <input
            inputMode="numeric"
            className={small}
            value={exercise.restS}
            onChange={(event) => {
              const restS = event.currentTarget.value;
              onChange((e) => ({ ...e, restS }));
            }}
          />
        </label>
        {!isLast && (
          <label className="flex min-h-11 items-center gap-2 text-small font-semibold">
            <input type="checkbox" checked={linked} onChange={(event) => onLink(event.currentTarget.checked)} />
            {m.routine_superset_next()}
          </label>
        )}
      </div>
    </>
  );
}

/** Searches the exercise library and adds the chosen exercise at the end. */
export function AddExercise({ userId, onAdd }: Readonly<{ userId: string; onAdd: (exerciseId: string) => void }>) {
  const [q, setQ] = useState<string | null>(null);
  const query = useInfiniteQuery({
    ...exercisePagesQuery(userId, getLocale(), q ? { q } : {}),
    enabled: q !== null,
  });
  const first = query.data?.pages[0];
  const items = typeof first === 'object' && first !== null ? first.items.slice(0, 10) : [];
  return (
    <section aria-labelledby="routine-add-title" className={`${box} flex flex-col gap-3 p-4`}>
      <h2 id="routine-add-title" className="font-bold">
        {m.routine_add_exercise()}
      </h2>
      <form
        role="search"
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const value = new FormData(event.currentTarget).get('q');
          setQ(typeof value === 'string' ? value.trim() : '');
        }}
      >
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-small font-semibold">
          {m.routine_find_exercise()}
          <input type="search" name="q" className={controlClass} />
        </label>
        <button type="submit" className={`${secondaryButton} h-11`}>
          {m.exercises_search_submit()}
        </button>
      </form>
      {items.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {items.map((exercise) => (
            <li key={exercise.id} className="flex items-center justify-between gap-4 py-1">
              <span className="truncate">{exercise.name}</span>
              <button
                type="button"
                className={secondaryButton}
                aria-label={m.routine_add_named({ name: exercise.name })}
                onClick={() => onAdd(exercise.id)}
              >
                {m.routine_add()}
              </button>
            </li>
          ))}
        </ul>
      )}
      {q !== null && query.isSuccess && items.length === 0 && <p className="text-muted">{m.exercises_empty()}</p>}
    </section>
  );
}

function DeleteRoutine({
  userId,
  id,
  version,
  onConflict,
}: Readonly<{ userId: string; id: string; version: number; onConflict: () => void }>) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');
  async function confirm() {
    setStep('pending');
    const result = await settle(removeRoutine({ data: { userId, id, version } }));
    if (!result.ok && leaveOnSessionError(result.error, `/strength/routines/${id}`)) return;
    if (!result.ok && result.error === 'conflict') {
      setStep('idle');
      return onConflict();
    }
    if (!result.ok && result.error !== 'not_found') return setStep('failed');
    void queryClient.invalidateQueries({ queryKey: ['routines', userId] });
    await navigate({ to: '/strength/routines' });
  }
  return (
    <section
      aria-label={m.routine_delete_title()}
      className={`${box} flex flex-wrap items-center gap-3 border-danger p-4`}
    >
      <h2 className="flex-1 text-lead text-danger">{m.routine_delete_title()}</h2>
      {step === 'idle' ? (
        <button type="button" className={dangerButton} onClick={() => setStep('confirm')}>
          {m.strength_delete()}
        </button>
      ) : (
        <>
          {step === 'failed' && (
            <p role="alert" className="w-full text-danger">
              {m.strength_save_error()}
            </p>
          )}
          <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
            {m.strength_delete_confirm()}
          </button>
          <button type="button" className={secondaryButton} onClick={() => setStep('idle')}>
            {m.strength_cancel()}
          </button>
        </>
      )}
    </section>
  );
}
