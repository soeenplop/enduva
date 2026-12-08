import type {
  MedicationDoseUnit,
  MedicationEffect,
  MedicationFrequency,
  MedicationPeriod,
  MedicationPeriodData,
  MedicationSubstance,
} from '@enduva/api-client';

// The medication form's values (#488): the inputs hold text, the API takes the ranges of its database checks.

export interface MedicationForm {
  readonly substance: MedicationSubstance;
  readonly customSubstance: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly doseAmount: string;
  readonly doseUnit: MedicationDoseUnit;
  readonly frequency: MedicationFrequency;
  readonly effect: MedicationEffect;
  readonly effectValue: string;
}

/** The kcal and percent ranges of the effect (MEDICATION_EFFECT_RANGES in @enduva/contracts). */
export const EFFECT_RANGES = { fixed: [-1500, 1500], percent: [-50, 50] } as const;

const text = (value: number | null) => (value === null ? '' : String(value));

/** The form's starting values: a stored period, or a new weekly one starting `today`. */
export const medicationForm = (period: MedicationPeriod | undefined, today: string): MedicationForm => ({
  substance: period?.substance ?? 'semaglutide',
  customSubstance: period?.customSubstance ?? '',
  startDate: period?.startDate ?? today,
  endDate: period?.endDate ?? '',
  doseAmount: text(period?.doseAmount ?? null),
  doseUnit: period?.doseUnit ?? 'mg',
  frequency: period?.frequency ?? 'weekly',
  effect: period?.effect ?? 'none',
  effectValue: text(period?.effectValue ?? null),
});

const parse = (value: string) => (value.trim() === '' ? null : Number(value.trim().replace(',', '.')));

/** The period to save from the form, or undefined if a value is missing or out of the API's range. */
export function medicationPayload(form: MedicationForm): MedicationPeriodData | undefined {
  const custom = form.customSubstance.trim();
  const dose = parse(form.doseAmount);
  const effectValue = form.effect === 'none' ? null : parse(form.effectValue);
  const endDate = form.endDate === '' ? null : form.endDate;
  if (form.substance === 'other' && (custom === '' || custom.length > 80)) return undefined;
  if (form.startDate === '' || (endDate !== null && endDate < form.startDate)) return undefined;
  if (dose === null || !(dose > 0 && dose <= 10000)) return undefined;
  if (form.effect !== 'none') {
    const [min, max] = EFFECT_RANGES[form.effect];
    if (effectValue === null || !(effectValue >= min && effectValue <= max)) return undefined;
  }
  return {
    substance: form.substance,
    customSubstance: form.substance === 'other' ? custom : null,
    startDate: form.startDate,
    endDate,
    doseAmount: dose,
    doseUnit: form.doseUnit,
    frequency: form.frequency,
    effect: form.effect,
    effectValue,
  };
}

/** A period ended on `day` (or on its start day, if it starts later), for the "End" action. */
export const endedOn = (period: MedicationPeriod, day: string): MedicationPeriodData => ({
  substance: period.substance,
  customSubstance: period.customSubstance,
  startDate: period.startDate,
  endDate: day < period.startDate ? period.startDate : day,
  doseAmount: period.doseAmount,
  doseUnit: period.doseUnit,
  frequency: period.frequency,
  effect: period.effect,
  effectValue: period.effectValue,
});
