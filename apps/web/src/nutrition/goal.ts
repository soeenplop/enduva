import type {
  NutritionActivityLevel,
  NutritionActivitySource,
  NutritionGoal,
  NutritionGoalData,
  NutritionGoalType,
} from '@enduva/api-client';

// The goal form's values (task 3.6b): the inputs hold text, the API takes any number in its ranges. A field the user
// didn't touch goes back exactly as stored, so a value like 0.33 kg/week or a fat share of 0.3333 is never rounded
// by a save that changed something else.

export interface GoalForm {
  readonly goal: NutritionGoalType;
  readonly pace: string;
  readonly activitySource: NutritionActivitySource;
  /** Shown only for `estimate`. */
  readonly activityLevel: NutritionActivityLevel;
  /** Percent of the measured active energy counted, 0–100 in steps of 10; shown only for `measure`. */
  readonly sharePercent: number;
  /** Days of the averaging window, 1–7; shown only for `measure`. */
  readonly windowDays: number;
  /** g per kg body weight; empty for the default. */
  readonly protein: string;
  /** Percent of kcal; empty for the default. */
  readonly fatPercent: string;
}

/** A number as an input shows it: no float noise (0.325 × 100 is 32.5, not 32.50000000000001). */
const text = (value: number | null | undefined, factor = 1) =>
  value === null || value === undefined ? '' : String(Number((value * factor).toPrecision(12)));

/** The form's starting values: the stored goal, or the defaults for a new one. */
export const goalForm = (goal: NutritionGoal | undefined): GoalForm => ({
  goal: goal?.goal ?? 'maintain',
  pace: text(goal?.paceKgPerWeek ?? 0.5),
  activitySource: goal?.activitySource ?? 'estimate',
  activityLevel: goal?.activityLevel ?? 'moderate',
  sharePercent: Math.round((goal?.activeEnergyShare ?? 0.7) * 100),
  windowDays: goal?.activeEnergyWindowDays ?? 7,
  protein: text(goal?.proteinGPerKg),
  fatPercent: text(goal?.fatShare, 100),
});

const parse = (value: string) => (value.trim() === '' ? null : Number(value.trim().replace(',', '.')));

/**
 * The goal to save from the form, or undefined if a value is out of the API's range. Numbers the user didn't change
 * keep their stored value; for `maintain` the stored pace stays, as the API ignores it.
 */
export function goalPayload(stored: NutritionGoal | undefined, form: GoalForm): NutritionGoalData | undefined {
  const initial = goalForm(stored);
  const keep = <T>(key: 'pace' | 'protein' | 'fatPercent', storedValue: T, parsed: () => T): T =>
    stored !== undefined && form[key] === initial[key] ? storedValue : parsed();
  const pace =
    form.goal === 'maintain'
      ? (stored?.paceKgPerWeek ?? 0)
      : keep('pace', stored?.paceKgPerWeek ?? null, () => parse(form.pace));
  const protein = keep('protein', stored?.proteinGPerKg ?? null, () => parse(form.protein));
  const fatShare = keep('fatPercent', stored?.fatShare ?? null, () => {
    const percent = parse(form.fatPercent);
    return percent === null ? null : Number((percent / 100).toPrecision(12));
  });
  if (
    pace === null ||
    !(pace >= 0 && pace <= 1) ||
    (protein !== null && !(protein >= 0.5 && protein <= 4)) ||
    (fatShare !== null && !(fatShare >= 0.1 && fatShare <= 0.6))
  )
    return undefined;
  return {
    goal: form.goal,
    paceKgPerWeek: pace,
    activitySource: form.activitySource,
    activityLevel: form.activityLevel,
    activeEnergyShare: Math.round(form.sharePercent / 10) / 10,
    activeEnergyWindowDays: form.windowDays,
    proteinGPerKg: protein,
    fatShare,
  };
}
