import type { GeneratedProgram } from '@enduva/api-client';
import { ExerciseEquipment, type RoutineGenerationRequest, routineGoals, trainingExperiences } from '@enduva/contracts';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { box } from '../activities/ui';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { type GenerateError, generateProgram, saveProgram } from '../strength/generate.functions';
import { equipmentName } from '../strength/labels';
import { newSaveIdentity, type SaveIdentity } from '../strength/program-save';
import { exerciseQuery, leaveOnSessionError } from '../strength/queries';

export const Route = createFileRoute('/strength/routines/generate')({
  head: () => ({ meta: [{ title: `${m.routine_generate_title()} · ${m.meta_title()}` }] }),
  component: GeneratePage,
});

const goalName = {
  strength: m.routine_goal_strength,
  hypertrophy: m.routine_goal_hypertrophy,
  general_fitness: m.routine_goal_general_fitness,
} satisfies Record<(typeof routineGoals)[number], () => string>;
const experienceName = {
  beginner: m.routine_experience_beginner,
  intermediate: m.routine_experience_intermediate,
  advanced: m.routine_experience_advanced,
} satisfies Record<(typeof trainingExperiences)[number], () => string>;
/** Bodyweight (`none`) is always offered, so it isn't a choice. */
const equipmentChoices = ExerciseEquipment.options.filter((e) => e !== 'none');

const saveFailures = ['save_failed', 'save_incomplete', 'save_invalid'] as const;
type SaveFailure = (typeof saveFailures)[number];
const saveFailureText: Record<SaveFailure, () => string> = {
  save_failed: m.routine_generate_save_error,
  save_incomplete: m.routine_generate_save_incomplete,
  save_invalid: m.routine_generate_save_invalid,
};

const errorText: Record<Exclude<GenerateError, 'signed_out' | 'account_changed'>, () => string> = {
  ai_consent_required: m.routine_generate_ai_consent,
  consent_required: m.routine_generate_health_consent,
  quota_exceeded: m.routine_generate_quota,
  busy: m.routine_generate_busy,
  not_configured: m.routine_generate_not_configured,
  no_program: m.routine_generate_no_program,
  unavailable: m.routine_generate_error,
};

/** AI routine generation (task 2.11): choices → a weekly program preview → saved into a new folder. */
function GeneratePage() {
  const { userId } = Route.useRouteContext();
  const hydrated = useHydrated();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [choices, setChoices] = useState<RoutineGenerationRequest>({
    goal: 'general_fitness',
    daysPerWeek: 3,
    experience: 'beginner',
    equipment: ['barbell', 'dumbbell'],
  });
  /** The program with the ids every save attempt of it uses, so a retry never saves it twice. */
  const [program, setProgram] = useState<{ program: GeneratedProgram; identity: SaveIdentity } | null>(null);
  const [status, setStatus] = useState<'idle' | 'generating' | 'saving' | SaveFailure | GenerateError>('idle');
  const busy = status === 'generating' || status === 'saving';

  async function generate() {
    setStatus('generating');
    const result = await generateProgram({ data: { userId, choices } }).catch(() => ({
      ok: false as const,
      error: 'unavailable' as const,
    }));
    if (!result.ok) {
      if (result.error === 'signed_out' || result.error === 'account_changed')
        return void leaveOnSessionError(result.error, '/strength/routines/generate');
      return setStatus(result.error);
    }
    setProgram({ program: result.program, identity: newSaveIdentity(result.program.routines.length) });
    setStatus('idle');
  }

  async function save({ program: kept, identity }: { program: GeneratedProgram; identity: SaveIdentity }) {
    setStatus('saving');
    const attempt = (current: SaveIdentity) =>
      saveProgram({
        data: { userId, identity: current, folderName: kept.name, routines: kept.routines },
      }).catch(() => ({ ok: false as const, error: 'unavailable' as const }));
    let result = await attempt(identity);
    if (!result.ok && result.error === 'folder_conflict') {
      // Keep the new identity before sending it: a lost answer may hide a successful save.
      setProgram({ program: kept, identity: result.identity });
      result = await attempt(result.identity);
    }
    if (!result.ok) {
      if (result.error === 'incomplete' || result.error === 'folder_conflict' || result.error === 'not_saved') {
        setProgram({ program: kept, identity: result.identity });
        return setStatus(result.error === 'incomplete' ? 'save_incomplete' : 'save_failed');
      }
      if (leaveOnSessionError(result.error, '/strength/routines/generate')) return;
      return setStatus(result.error === 'invalid' ? 'save_invalid' : 'save_failed');
    }
    await queryClient.invalidateQueries({ queryKey: ['routines', userId] });
    await navigate({ to: '/strength/routines' });
  }

  const set = (change: Partial<RoutineGenerationRequest>) => setChoices((current) => ({ ...current, ...change }));
  const toggle = (equipment: (typeof equipmentChoices)[number], on: boolean) =>
    set({ equipment: on ? [...choices.equipment, equipment] : choices.equipment.filter((e) => e !== equipment) });
  const error = status in errorText ? errorText[status as keyof typeof errorText] : undefined;

  return (
    <>
      <PageHeader
        id="generate-title"
        title={m.routine_generate_title()}
        subtitle={m.routine_generate_subtitle()}
        actions={
          <Link to="/strength/routines" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.routines_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <form
          className={`${card} flex flex-col gap-4`}
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              label={m.routine_generate_goal()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.goal}
                  onChange={(e) => set({ goal: e.currentTarget.value as RoutineGenerationRequest['goal'] })}
                >
                  {routineGoals.map((goal) => (
                    <option key={goal} value={goal}>
                      {goalName[goal]()}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.routine_generate_days()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.daysPerWeek}
                  onChange={(e) => set({ daysPerWeek: Number(e.currentTarget.value) })}
                >
                  {[1, 2, 3, 4, 5, 6].map((days) => (
                    <option key={days} value={days}>
                      {days}
                    </option>
                  ))}
                </select>
              )}
            />
            <Field
              label={m.routine_generate_experience()}
              control={(id) => (
                <select
                  id={id}
                  className={selectControl}
                  value={choices.experience}
                  onChange={(e) => set({ experience: e.currentTarget.value as RoutineGenerationRequest['experience'] })}
                >
                  {trainingExperiences.map((level) => (
                    <option key={level} value={level}>
                      {experienceName[level]()}
                    </option>
                  ))}
                </select>
              )}
            />
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-small font-semibold">{m.routine_generate_equipment()}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {equipmentChoices.map((equipment) => (
                <label key={equipment} className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={choices.equipment.includes(equipment)}
                    onChange={(e) => toggle(equipment, e.currentTarget.checked)}
                  />
                  {equipmentName[equipment]()}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className={`${primaryButton} gap-2`} disabled={!hydrated || busy}>
              <Icon name="add" size={18} />
              {m.routine_generate_submit()}
            </button>
            {status === 'generating' && (
              <p role="status" className="text-muted">
                {m.routine_generate_pending()}
              </p>
            )}
            {error !== undefined && (
              <p role="alert" className="text-danger">
                {error()}{' '}
                {(status === 'ai_consent_required' || status === 'consent_required') && (
                  <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
                    {m.endurance_consent_link()}
                  </Link>
                )}
              </p>
            )}
          </div>
        </form>
        {program !== null && (
          <ProgramPreview
            userId={userId}
            program={program.program}
            busy={busy}
            failure={saveFailures.includes(status as SaveFailure) ? (status as SaveFailure) : null}
            onSave={() => void save(program)}
          />
        )}
      </div>
    </>
  );
}

function ProgramPreview({
  userId,
  program,
  busy,
  failure,
  onSave,
}: Readonly<{
  userId: string;
  program: GeneratedProgram;
  busy: boolean;
  failure: SaveFailure | null;
  onSave: () => void;
}>) {
  const locale = getLocale();
  const ids = [...new Set(program.routines.flatMap((r) => r.exercises.map((e) => e.exerciseId)))];
  const details = useQueries({ queries: ids.map((id) => exerciseQuery(userId, locale, id)) });
  const nameOf = (id: string) => {
    const data = details[ids.indexOf(id)]?.data;
    return typeof data === 'object' && data !== null ? data.name : m.routine_exercise_unknown();
  };
  return (
    <section aria-labelledby="program-title" className="flex flex-col gap-4">
      <h2 id="program-title" className="text-lead font-bold">
        {program.name}
      </h2>
      <p className="text-small text-muted">{m.routine_generate_note()}</p>
      {program.routines.map((routine) => (
        <section key={routine.sortOrder} aria-label={routine.name} className={`${box} flex flex-col`}>
          <h3 className="border-b border-border px-4 py-2 font-bold">{routine.name}</h3>
          <ul className="divide-y divide-border">
            {routine.exercises.map((exercise) => {
              const first = exercise.sets[0];
              const reps =
                first?.repsMax === null || first?.repsMax === undefined
                  ? String(first?.reps ?? '')
                  : `${first.reps}–${first.repsMax}`;
              return (
                <li key={exercise.exerciseId} className="flex items-center justify-between gap-4 px-4 py-2">
                  <span className="truncate">{nameOf(exercise.exerciseId)}</span>
                  <span className="shrink-0 text-small text-muted">
                    {m.routine_generate_sets({ sets: String(exercise.sets.length), reps })}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryButton} disabled={busy} onClick={onSave}>
          {m.routine_generate_save({ name: program.name })}
        </button>
        {failure !== null && (
          <p role="alert" className="text-danger">
            {saveFailureText[failure]()}
          </p>
        )}
      </div>
    </section>
  );
}
