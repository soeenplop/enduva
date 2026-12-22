import type {
  NutritionActivityLevel,
  NutritionActivitySource,
  NutritionGoal,
  NutritionGoalType,
} from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { LoadError, useAccountGuard } from '../activities/ui';
import { card, controlClass, Field, primaryButton, selectControl, useHydrated } from '../components/form';
import { PageHeader } from '../components/PageHeader';
import { ConsentRequired, grams, kcal, NutritionTabs, useToday, writeErrorText } from '../nutrition/DiaryUi';
import { goalKcalDelta } from '@enduva/domain';
import { removeGoal, saveGoal } from '../nutrition/goal.functions';
import { type GoalForm as GoalFormValues, goalForm, goalPayload } from '../nutrition/goal';
import { goalQuery, loaded, targetsQuery } from '../nutrition/queries';
import { MedicationSection } from '../nutrition/MedicationSection';
import { MeasuredActivity, MedicationAdjustment, MissingInputs, TargetBreakdown } from '../nutrition/Targets';
import { type Status, useWrite } from '../nutrition/write';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/nutrition/goal')({
  head: () => ({ meta: [{ title: `${m.goal_title()} · ${m.meta_title()}` }] }),
  component: GoalPage,
});

const goalTypes: Readonly<Record<NutritionGoalType, () => string>> = {
  lose: m.goal_type_lose,
  maintain: m.goal_type_maintain,
  gain: m.goal_type_gain,
};
const activityLevels: Readonly<Record<NutritionActivityLevel, () => string>> = {
  sedentary: m.goal_activity_sedentary,
  light: m.goal_activity_light,
  moderate: m.goal_activity_moderate,
  active: m.goal_activity_active,
  very_active: m.goal_activity_very_active,
};
const activitySources: Readonly<Record<NutritionActivitySource, () => string>> = {
  estimate: m.goal_source_estimate,
  measure: m.goal_source_measure,
};
const windowOptions = [1, 2, 3, 4, 5, 6, 7] as const;

/** The nutrition goal (task 3.5), the targets it gives today and the medication periods (#488). */
function GoalPage() {
  const { userId } = Route.useRouteContext();
  const query = useQuery(goalQuery(userId));
  useAccountGuard([query.data], '/nutrition/goal');
  const today = useToday();
  let body;
  if (query.isError) body = <LoadError message={m.goal_error()} onRetry={() => void query.refetch()} />;
  else if (query.isPending) body = <p className="text-muted">{m.foods_loading()}</p>;
  else if (query.data === 'consent_required') body = <ConsentRequired text={m.goal_form_consent()} />;
  else body = <GoalEditor key={userId} userId={userId} goal={loaded(query.data)} />;
  return (
    <>
      <PageHeader id="goal-title" title={m.goal_title()} subtitle={m.goal_subtitle()} />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {body}
        {today !== null && <TodayTargets userId={userId} date={today} />}
        {today !== null && <MedicationSection userId={userId} today={today} />}
      </div>
    </>
  );
}

type GoalProps = Readonly<{ userId: string; goal: NutritionGoal | undefined }>;

// The server refresh replaces the draft before useWrite returns. Keep feedback outside that keyed form.
function GoalEditor({ userId, goal }: GoalProps) {
  const [savedVersion, setSavedVersion] = useState<string>();
  return (
    <GoalForm
      key={goal?.updatedAt ?? 'new'}
      userId={userId}
      goal={goal}
      saved={goal !== undefined && savedVersion === goal.updatedAt}
      onSaved={setSavedVersion}
    />
  );
}

function GoalForm({
  userId,
  goal,
  saved,
  onSaved,
}: GoalProps & {
  readonly saved: boolean;
  readonly onSaved: (version: string | undefined) => void;
}) {
  const write = useWrite(['targets', userId], '/nutrition/goal');
  const hydrated = useHydrated();
  const [form, setForm] = useState<GoalFormValues>(() => goalForm(goal));
  const set = (change: Partial<GoalFormValues>) => {
    onSaved(undefined);
    setForm({ ...form, ...change });
  };
  const [state, setState] = useState<Status>('idle');

  async function remove() {
    onSaved(undefined);
    setState('pending');
    const result = await write(removeGoal({ data: { userId } }));
    setState(result.ok ? 'idle' : { error: writeErrorText(result.error) });
  }

  async function submit() {
    const data = goalPayload(goal, form);
    if (data === undefined) return setState({ error: m.goal_invalid() });
    onSaved(undefined);
    setState('pending');
    const result = await write(saveGoal({ data: { userId, goal: data } }));
    if (result.ok) onSaved(result.data.updatedAt);
    setState(result.ok ? 'idle' : { error: writeErrorText(result.error) });
  }

  const field = 'flex flex-col gap-1 text-small font-semibold';
  return (
    <section aria-labelledby="goal-form-title" className={card}>
      <h2 id="goal-form-title" className="mb-3 text-lead font-bold">
        {goal === undefined ? m.goal_new() : m.goal_edit()}
      </h2>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field
          label={m.goal_type()}
          control={(id) => (
            <select
              id={id}
              value={form.goal}
              className={selectControl}
              onChange={(e) => set({ goal: e.target.value as NutritionGoalType })}
            >
              {Object.entries(goalTypes).map(([value, label]) => (
                <option key={value} value={value}>
                  {label()}
                </option>
              ))}
            </select>
          )}
        />
        <label className={field}>
          {m.goal_pace()}
          <input
            type="number"
            inputMode="decimal"
            min={0}
            max={1}
            step="any"
            disabled={form.goal === 'maintain'}
            value={form.goal === 'maintain' ? '0' : form.pace}
            className={controlClass}
            onChange={(e) => set({ pace: e.target.value })}
          />
          {Number.isFinite(Number(form.pace)) && (
            <span>{m.settings_delta({ value: kcal(goalKcalDelta(form.goal, Number(form.pace))) })}</span>
          )}
        </label>
        <details className="space-y-4 sm:col-span-2">
          <summary className="cursor-pointer font-semibold">{m.profile_advanced()}</summary>
          <Field
            label={m.goal_source()}
            hint={m.goal_source_hint()}
            control={(id) => (
              <select
                aria-describedby={`${id}-hint`}
                id={id}
                name="activitySource"
                value={form.activitySource}
                className={selectControl}
                onChange={(e) => set({ activitySource: e.target.value as NutritionActivitySource })}
              >
                {Object.entries(activitySources).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label()}
                  </option>
                ))}
              </select>
            )}
          />
          {form.activitySource === 'estimate' ? (
            <Field
              label={m.goal_activity()}
              control={(id) => (
                <select
                  id={id}
                  name="activityLevel"
                  value={form.activityLevel}
                  className={selectControl}
                  onChange={(e) => set({ activityLevel: e.target.value as NutritionActivityLevel })}
                >
                  {Object.entries(activityLevels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label()}
                    </option>
                  ))}
                </select>
              )}
            />
          ) : (
            <>
              <Field
                label={m.goal_share({ percent: form.sharePercent })}
                hint={m.goal_share_hint()}
                control={(id) => (
                  <input
                    id={id}
                    name="activeEnergyShare"
                    type="range"
                    min={0}
                    max={100}
                    step={10}
                    aria-describedby={`${id}-hint`}
                    aria-valuetext={`${form.sharePercent} %`}
                    value={form.sharePercent}
                    className="h-11 accent-primary"
                    onChange={(e) => set({ sharePercent: Number(e.target.value) })}
                  />
                )}
              />
              <Field
                label={m.goal_window()}
                hint={m.goal_window_hint()}
                control={(id) => (
                  <select
                    aria-describedby={`${id}-hint`}
                    id={id}
                    name="activeEnergyWindowDays"
                    value={form.windowDays}
                    className={selectControl}
                    onChange={(e) => set({ windowDays: Number(e.target.value) })}
                  >
                    {windowOptions.map((days) => (
                      <option key={days} value={days}>
                        {days === 1 ? m.goal_window_today() : m.goal_window_days({ days })}
                      </option>
                    ))}
                  </select>
                )}
              />
            </>
          )}
          <label className={field}>
            {m.goal_protein()}
            <input
              type="number"
              inputMode="decimal"
              min={0.5}
              max={4}
              step="any"
              placeholder="1.8"
              value={form.protein}
              className={controlClass}
              onChange={(e) => set({ protein: e.target.value })}
            />
          </label>
          <label className={field}>
            {m.goal_fat()}
            <input
              type="number"
              inputMode="decimal"
              min={10}
              max={60}
              step="any"
              placeholder="30"
              value={form.fatPercent}
              className={controlClass}
              onChange={(e) => set({ fatPercent: e.target.value })}
            />
          </label>
          <p className="text-small text-muted sm:col-span-2">{m.goal_defaults_hint()}</p>
        </details>
        {saved && (
          <p role="status" className="text-success sm:col-span-2">
            {m.goal_saved()}
          </p>
        )}
        {typeof state === 'object' && (
          <p role="alert" className="text-danger sm:col-span-2">
            {state.error}
          </p>
        )}
        <div className="sm:col-span-2">
          <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
            {m.goal_save()}
          </button>
        </div>
      </form>
      {goal && (
        <button
          className="text-danger"
          type="button"
          disabled={!hydrated || state === 'pending'}
          onClick={() => void remove()}
        >
          {m.settings_remove_goal()}
        </button>
      )}
    </section>
  );
}

/** Today's targets from the goal, or what is still missing for them. */
function TodayTargets({ userId, date }: Readonly<{ userId: string; date: string }>) {
  const query = useQuery(targetsQuery(userId, date));
  useAccountGuard([query.data], '/nutrition/goal');
  let body;
  if (query.isError) body = <LoadError message={m.goal_targets_error()} onRetry={() => void query.refetch()} />;
  else if (query.data === 'consent_required') body = <ConsentRequired text={m.goal_consent()} />;
  else {
    const answer = loaded(query.data);
    const target = answer?.target;
    if (answer === undefined) body = <p className="text-muted">{m.foods_loading()}</p>;
    else if (target === undefined) body = <MissingInputs missing={answer.missing} />;
    else
      body = (
        <>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {(
              [
                ['energyKcal', m.nutrient_energy(), kcal(target.totalKcal)],
                ['protein', m.nutrient_protein(), grams(target.proteinG)],
                ['carbohydrate', m.nutrient_carbohydrate(), grams(target.carbsG)],
                ['fat', m.nutrient_fat(), grams(target.fatG)],
              ] as const
            ).map(([key, label, value]) => (
              <div key={key} data-target={key}>
                <dt className="text-small text-muted">{label}</dt>
                <dd className="font-headline text-lead font-bold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {target.restingKcal !== undefined && (
            <p className="text-small text-muted">{m.targets_resting({ rest: kcal(target.restingKcal) })}</p>
          )}
          {answer.activeEnergy !== undefined && <MeasuredActivity active={answer.activeEnergy} isToday />}
          <MedicationAdjustment kcal={target.medicationKcal} />
          {target.proteinCapped && <p className="text-small text-warning">{m.goal_protein_capped()}</p>}
          <TargetBreakdown target={target} share={answer.activeEnergy?.share} />
        </>
      );
  }
  return (
    <section aria-labelledby="goal-targets-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="goal-targets-title" className="text-lead font-bold">
        {m.goal_targets_today()}
      </h2>
      {body}
    </section>
  );
}
