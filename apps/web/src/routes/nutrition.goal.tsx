import type {
  NutritionActivityLevel,
  NutritionDynamicMode,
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
import { saveGoal } from '../nutrition/goal.functions';
import { goalQuery, loaded, targetsQuery } from '../nutrition/queries';
import { MissingInputs } from '../nutrition/Targets';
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
const dynamicModes: Readonly<Record<NutritionDynamicMode, () => string>> = {
  off: m.goal_dynamic_off,
  partial: m.goal_dynamic_partial,
  full: m.goal_dynamic_full,
};

/** The nutrition goal (task 3.5) and the targets it gives today. */
function GoalPage() {
  const { userId } = Route.useRouteContext();
  const query = useQuery(goalQuery(userId));
  useAccountGuard([query.data], '/nutrition/goal');
  const today = useToday();
  let body;
  if (query.isError) body = <LoadError message={m.goal_error()} onRetry={() => void query.refetch()} />;
  else if (query.isPending) body = <p className="text-muted">{m.foods_loading()}</p>;
  else body = <GoalForm userId={userId} goal={loaded(query.data)} />;
  return (
    <>
      <PageHeader id="goal-title" title={m.goal_title()} subtitle={m.goal_subtitle()} />
      <NutritionTabs />
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        {body}
        {today !== null && <TodayTargets userId={userId} date={today} />}
      </div>
    </>
  );
}

const text = (value: number | null | undefined, factor = 1) =>
  value === null || value === undefined ? '' : String(Math.round(value * factor * 100) / 100);
const num = (value: string) => (value.trim() === '' ? null : Number(value.replace(',', '.')));

function GoalForm({ userId, goal }: Readonly<{ userId: string; goal: NutritionGoal | undefined }>) {
  const write = useWrite(['targets', userId], '/nutrition/goal');
  const hydrated = useHydrated();
  const [type, setType] = useState<NutritionGoalType>(goal?.goal ?? 'maintain');
  const [pace, setPace] = useState(text(goal?.paceKgPerWeek ?? 0.5));
  const [activity, setActivity] = useState<NutritionActivityLevel>(goal?.activityLevel ?? 'moderate');
  const [dynamic, setDynamic] = useState<NutritionDynamicMode>(goal?.dynamicMode ?? 'partial');
  const [protein, setProtein] = useState(text(goal?.proteinGPerKg));
  const [fatPercent, setFatPercent] = useState(text(goal?.fatShare, 100));
  const [state, setState] = useState<Status | 'saved'>('idle');

  async function submit() {
    const paceValue = type === 'maintain' ? 0 : num(pace);
    const proteinValue = num(protein);
    const fatValue = num(fatPercent);
    if (
      paceValue === null ||
      !(paceValue >= 0 && paceValue <= 1) ||
      (proteinValue !== null && !(proteinValue >= 0.5 && proteinValue <= 4)) ||
      (fatValue !== null && !(fatValue >= 10 && fatValue <= 60))
    )
      return setState({ error: m.goal_invalid() });
    setState('pending');
    const result = await write(
      saveGoal({
        data: {
          userId,
          goal: {
            goal: type,
            paceKgPerWeek: paceValue,
            activityLevel: activity,
            dynamicMode: dynamic,
            trainingEnergyFactor: goal?.trainingEnergyFactor ?? null,
            proteinGPerKg: proteinValue,
            fatShare: fatValue === null ? null : Math.round(fatValue * 10) / 1000,
          },
        },
      }),
    );
    setState(result.ok ? 'saved' : { error: writeErrorText(result.error) });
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
              value={type}
              className={selectControl}
              onChange={(e) => setType(e.target.value as NutritionGoalType)}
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
            step={0.05}
            disabled={type === 'maintain'}
            value={type === 'maintain' ? '0' : pace}
            className={controlClass}
            onChange={(e) => setPace(e.target.value)}
          />
        </label>
        <Field
          label={m.goal_activity()}
          control={(id) => (
            <select
              id={id}
              value={activity}
              className={selectControl}
              onChange={(e) => setActivity(e.target.value as NutritionActivityLevel)}
            >
              {Object.entries(activityLevels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label()}
                </option>
              ))}
            </select>
          )}
        />
        <Field
          label={m.goal_dynamic()}
          hint={m.goal_dynamic_hint()}
          control={(id) => (
            <select
              aria-describedby={`${id}-hint`}
              id={id}
              value={dynamic}
              className={selectControl}
              onChange={(e) => setDynamic(e.target.value as NutritionDynamicMode)}
            >
              {Object.entries(dynamicModes).map(([value, label]) => (
                <option key={value} value={value}>
                  {label()}
                </option>
              ))}
            </select>
          )}
        />
        <label className={field}>
          {m.goal_protein()}
          <input
            type="number"
            inputMode="decimal"
            min={0.5}
            max={4}
            step={0.1}
            placeholder="1.8"
            value={protein}
            className={controlClass}
            onChange={(e) => setProtein(e.target.value)}
          />
        </label>
        <label className={field}>
          {m.goal_fat()}
          <input
            type="number"
            inputMode="decimal"
            min={10}
            max={60}
            step={1}
            placeholder="30"
            value={fatPercent}
            className={controlClass}
            onChange={(e) => setFatPercent(e.target.value)}
          />
        </label>
        <p className="text-small text-muted sm:col-span-2">{m.goal_defaults_hint()}</p>
        {state === 'saved' && (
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
          <p className="text-small text-muted">
            {m.goal_targets_basis({
              bmr: kcal(target.bmrKcal),
              base: kcal(target.baseKcal),
              training: kcal(target.trainingKcalAdded),
            })}
          </p>
          {target.proteinCapped && <p className="text-small text-warning">{m.goal_protein_capped()}</p>}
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
