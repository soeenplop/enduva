// AI plan generation (task 4.2): the model's answer turned into planned sessions, and validated. The answer is never
// trusted: it is converted into sessions of the requested weeks and sports (`planDraft`), every session must pass the
// session contract, and the plan must pass `planViolations`. Days without training become rest sessions.
import { PlannedSessionData, type PlanGenerationRequest } from '@enduva/contracts';
import {
  PLAN_MAX_SESSION_S,
  PLAN_MAX_SESSIONS_PER_DAY,
  PLAN_MAX_WEEKLY_INCREASE,
  PLAN_MIN_REST_DAYS_PER_WEEK,
  PLAN_WEEKLY_INCREASE_ALLOWANCE_S,
  planViolations,
} from '@enduva/domain';

import type { GeneratedPlanOutput, PlanGenerationInput } from '../prompts/plan-generation.js';
import { name } from './routine-generation.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** The day `offset` days after `day` (`YYYY-MM-DD`). */
export function addDays(day: string, offset: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
}

export function planGenerationInput(request: PlanGenerationRequest): PlanGenerationInput {
  return {
    focus: request.focus,
    goal: request.goal,
    sports: request.sports,
    experience: request.experience,
    weeks: request.weeks,
    daysPerWeek: request.daysPerWeek,
    hoursPerWeek: request.hoursPerWeek,
    firstDay: WEEKDAYS[new Date(`${request.startDate}T00:00:00Z`).getUTCDay()]!,
    rules: {
      maxSessionMinutes: PLAN_MAX_SESSION_S / 60,
      maxSessionsPerDay: PLAN_MAX_SESSIONS_PER_DAY,
      minRestDaysPerWeek: PLAN_MIN_REST_DAYS_PER_WEEK,
      maxWeeklyIncreasePercent: PLAN_MAX_WEEKLY_INCREASE * 100,
      weeklyIncreaseAllowanceMinutes: PLAN_WEEKLY_INCREASE_ALLOWANCE_S / 60,
    },
  };
}

export interface PlanDraft {
  readonly name: string;
  readonly endDate: string;
  readonly sessions: PlannedSessionData[];
}

/** A rest session for each of the plan's days without one in `perDay`. */
export const restSessions = (
  startDate: string,
  days: number,
  perDay: ReadonlyMap<string, unknown>,
): PlannedSessionData[] =>
  Array.from({ length: days }, (_, offset) => addDays(startDate, offset)).flatMap((date) =>
    perDay.has(date) ? [] : [PlannedSessionData.parse({ date, kind: 'rest' })],
  );

/** A model-supplied note as database text, or null when empty. */
const note = (value: string | null): string | null => (value === null ? null : name(value, '', 4000) || null);

/**
 * The model's plan as sessions, or `undefined` if it isn't one: not exactly the requested weeks, a day outside 1–7, a
 * sport that wasn't asked for, strength without a strength focus, or a session the contract refuses. Sessions keep
 * the model's order within a day; days without training get a rest session.
 */
export function planDraft(output: GeneratedPlanOutput, request: PlanGenerationRequest): PlanDraft | undefined {
  if (output.weeks.length !== request.weeks) return undefined;
  const sessions: PlannedSessionData[] = [];
  const perDay = new Map<string, number>();
  for (const [week, { sessions: generated }] of output.weeks.entries()) {
    for (const s of generated) {
      if (!Number.isInteger(s.day) || s.day < 1 || s.day > 7) return undefined;
      if (
        s.kind === 'strength'
          ? request.focus === 'endurance'
          : !(request.sports as readonly string[]).includes(s.sport ?? '')
      )
        return undefined;
      const date = addDays(request.startDate, week * 7 + s.day - 1);
      const sortOrder = perDay.get(date) ?? 0;
      perDay.set(date, sortOrder + 1);
      const endurance = s.kind === 'endurance';
      const parsed = PlannedSessionData.safeParse({
        date,
        sortOrder,
        kind: s.kind,
        sport: endurance ? s.sport : null,
        title: name(s.title, s.kind === 'strength' ? 'Strength' : 'Endurance', 200),
        notes: note(s.notes),
        targets: {
          durationS: Math.round(s.durationMin * 60),
          distanceM: endurance && s.distanceKm !== null && s.distanceKm > 0 ? Math.round(s.distanceKm * 1000) : null,
          // An unknown zone is dropped rather than failing the plan.
          zone: endurance && s.zone !== null && s.zone >= 1 && s.zone <= 5 ? s.zone : null,
          workout: null,
        },
      });
      if (!parsed.success) return undefined;
      sessions.push(parsed.data);
    }
  }
  const days = request.weeks * 7;
  sessions.push(...restSessions(request.startDate, days, perDay));
  sessions.sort((a, b) => a.date.localeCompare(b.date) || a.sortOrder - b.sortOrder);
  return { name: name(output.name, 'Training plan', 200), endDate: addDays(request.startDate, days - 1), sessions };
}

/** The model's plan as a valid draft, or `undefined` if it can't be converted or breaks a validation rule. */
export function validPlanDraft(output: GeneratedPlanOutput, request: PlanGenerationRequest): PlanDraft | undefined {
  const draft = planDraft(output, request);
  if (draft === undefined) return undefined;
  const violations = planViolations({
    startDate: request.startDate,
    endDate: draft.endDate,
    sessions: draft.sessions.map((s) => ({ date: s.date, kind: s.kind, durationS: s.targets.durationS })),
    maxTrainingDaysPerWeek: request.daysPerWeek,
    weeklyBudgetS: request.hoursPerWeek * 3600,
  });
  return violations.length === 0 ? draft : undefined;
}
