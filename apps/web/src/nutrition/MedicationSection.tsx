import type {
  MedicationDoseUnit,
  MedicationEffect,
  MedicationFrequency,
  MedicationPeriod,
  MedicationSubstance,
} from '@enduva/api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { LoadError, useAccountGuard } from '../activities/ui';
import { card, Field, primaryButton, secondaryButton, selectControl, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { ConsentRequired, formatDay, writeErrorText } from './DiaryUi';
import { addMedication, removeMedication, saveMedication } from './medication.functions';
import { EFFECT_RANGES, endedOn, type MedicationForm, medicationForm, medicationPayload } from './medication';
import { loaded, medicationsQuery } from './queries';
import { signed } from './Targets';
import type { Outcome } from '../strength/outcome';
import { type Status, useWrite } from './write';

// The goal page's medication section (#488): GLP-1 and similar medication with the effect on the kcal target the user
// chooses. Enduva gives no medical advice; the note says so.

export const substances: Readonly<Record<MedicationSubstance, () => string>> = {
  semaglutide: m.medication_substance_semaglutide,
  tirzepatide: m.medication_substance_tirzepatide,
  liraglutide: m.medication_substance_liraglutide,
  dulaglutide: m.medication_substance_dulaglutide,
  other: m.medication_substance_other,
};
const units: Readonly<Record<MedicationDoseUnit, () => string>> = {
  mg: m.medication_unit_mg,
  mcg: m.medication_unit_mcg,
};
const frequencies: Readonly<Record<MedicationFrequency, () => string>> = {
  daily: m.medication_frequency_daily,
  weekly: m.medication_frequency_weekly,
};
const effects: Readonly<Record<MedicationEffect, () => string>> = {
  none: m.medication_effect_none,
  fixed: m.medication_effect_fixed,
  percent: m.medication_effect_percent,
};

/** A dose with the precision it was recorded with, e.g. 0.25 or 0.0004. */
const formatDose = (value: number) => new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 20 }).format(value);

const substanceName = (period: MedicationPeriod) =>
  period.substance === 'other' ? (period.customSubstance ?? '') : substances[period.substance]();

const effectText = (period: MedicationPeriod) =>
  period.effect === 'fixed'
    ? m.medication_effect_fixed_text({ kcal: signed(period.effectValue ?? 0) })
    : period.effect === 'percent'
      ? m.medication_effect_percent_text({ percent: signed(period.effectValue ?? 0) })
      : m.medication_effect_none_text();

const isActive = (period: MedicationPeriod, today: string) =>
  period.startDate <= today && (period.endDate === null || period.endDate >= today);

/** The medication periods with add, edit, end and delete. */
export function MedicationSection({ userId, today }: Readonly<{ userId: string; today: string }>) {
  const query = useQuery(medicationsQuery(userId));
  useAccountGuard([query.data], '/nutrition/goal');
  const write = useWrite(['targets', userId], '/nutrition/goal');
  const hydrated = useHydrated();
  // A period's id, 'new' for the add form, or null.
  const [editing, setEditing] = useState<string | null>(null);
  const [state, setState] = useState<Status | 'saved'>('idle');
  const periods = loaded(query.data)?.items;

  async function run<T>(call: Promise<Outcome<T>>) {
    setState('pending');
    const result = await write(call);
    setState(result.ok ? 'idle' : { error: writeErrorText(result.error) });
  }
  const saved = () => {
    setEditing(null);
    setState('saved');
  };

  let list;
  if (query.isError) list = <LoadError message={m.medication_error()} onRetry={() => void query.refetch()} />;
  else if (query.data === 'consent_required') list = <ConsentRequired text={m.medication_consent()} />;
  else if (periods === undefined) list = <p className="text-muted">{m.foods_loading()}</p>;
  else if (periods.length === 0) list = <p className="text-muted">{m.medication_empty()}</p>;
  else
    list = (
      <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
        {periods.map((period) =>
          editing === period.id ? (
            <li key={period.id} className="p-3">
              <PeriodForm
                userId={userId}
                today={today}
                period={period}
                write={write}
                onSaved={saved}
                onCancel={() => setEditing(null)}
              />
            </li>
          ) : (
            <li key={period.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-col gap-0.5">
                <p className="font-semibold">
                  {substanceName(period)} · {formatDose(period.doseAmount)} {units[period.doseUnit]()},{' '}
                  {frequencies[period.frequency]().toLowerCase()}
                  {isActive(period, today) && (
                    <span className="ml-2 rounded-full bg-surface-muted px-2 py-0.5 text-caption font-semibold">
                      {m.medication_active()}
                    </span>
                  )}
                </p>
                <p className="text-small text-muted">
                  {period.endDate === null
                    ? m.medication_since({ start: formatDay(period.startDate) })
                    : m.medication_range({ start: formatDay(period.startDate), end: formatDay(period.endDate) })}
                </p>
                <p className="text-small text-muted">{effectText(period)}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={!hydrated || editing !== null}
                  onClick={() => {
                    setState('idle');
                    setEditing(period.id);
                  }}
                >
                  {m.medication_edit()}
                </button>
                {(period.endDate === null || period.endDate > today) && period.startDate <= today && (
                  <button
                    type="button"
                    className={secondaryButton}
                    disabled={!hydrated || state === 'pending'}
                    onClick={() =>
                      void run(saveMedication({ data: { userId, id: period.id, period: endedOn(period, today) } }))
                    }
                  >
                    {m.medication_end_today()}
                  </button>
                )}
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={!hydrated || state === 'pending'}
                  onClick={() => void run(removeMedication({ data: { userId, id: period.id } }))}
                >
                  {m.medication_delete()}
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
    );

  return (
    <section aria-labelledby="medication-title" className={`${card} flex flex-col gap-3`}>
      <h2 id="medication-title" className="text-lead font-bold">
        {m.medication_title()}
      </h2>
      <p className="text-small text-muted">{m.medication_note()}</p>
      {list}
      {state === 'saved' && (
        <p role="status" className="text-success">
          {m.medication_saved()}
        </p>
      )}
      {typeof state === 'object' && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      {editing === 'new' ? (
        <PeriodForm userId={userId} today={today} write={write} onSaved={saved} onCancel={() => setEditing(null)} />
      ) : (
        <div>
          <button
            type="button"
            className={secondaryButton}
            disabled={!hydrated || editing !== null}
            onClick={() => {
              setState('idle');
              setEditing('new');
            }}
          >
            {m.medication_add()}
          </button>
        </div>
      )}
    </section>
  );
}

function PeriodForm({
  userId,
  today,
  period,
  write,
  onSaved,
  onCancel,
}: Readonly<{
  userId: string;
  today: string;
  period?: MedicationPeriod;
  write: ReturnType<typeof useWrite>;
  onSaved: () => void;
  onCancel: () => void;
}>) {
  const hydrated = useHydrated();
  const [form, setForm] = useState<MedicationForm>(() => medicationForm(period, today));
  const set = (change: Partial<MedicationForm>) => setForm({ ...form, ...change });
  const [state, setState] = useState<Status>('idle');

  async function submit() {
    const data = medicationPayload(form);
    if (data === undefined) return setState({ error: m.medication_invalid() });
    setState('pending');
    const result = await write(
      period === undefined
        ? addMedication({ data: { userId, period: data } })
        : saveMedication({ data: { userId, id: period.id, period: data } }),
    );
    if (result.ok) onSaved();
    else setState({ error: writeErrorText(result.error) });
  }

  const select = <T extends string>(
    label: string,
    value: T,
    options: Readonly<Record<T, () => string>>,
    onChange: (value: T) => void,
  ) => (
    <Field
      label={label}
      control={(id) => (
        <select id={id} value={value} className={selectControl} onChange={(e) => onChange(e.target.value as T)}>
          {(Object.entries(options) as [T, () => string][]).map(([key, text]) => (
            <option key={key} value={key}>
              {text()}
            </option>
          ))}
        </select>
      )}
    />
  );

  const range = form.effect === 'none' ? undefined : EFFECT_RANGES[form.effect];
  return (
    <form
      aria-label={period === undefined ? m.medication_new() : m.medication_edit_title()}
      className="grid gap-4 rounded-md border border-border p-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3 className="font-bold sm:col-span-2">
        {period === undefined ? m.medication_new() : m.medication_edit_title()}
      </h3>
      {select(m.medication_substance(), form.substance, substances, (substance) => set({ substance }))}
      {form.substance === 'other' ? (
        <Field
          label={m.medication_custom()}
          maxLength={80}
          value={form.customSubstance}
          onChange={(e) => set({ customSubstance: e.target.value })}
        />
      ) : (
        <div className="max-sm:hidden" />
      )}
      <Field
        label={m.medication_dose()}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        value={form.doseAmount}
        onChange={(e) => set({ doseAmount: e.target.value })}
      />
      {select(m.medication_unit(), form.doseUnit, units, (doseUnit) => set({ doseUnit }))}
      {select(m.medication_frequency(), form.frequency, frequencies, (frequency) => set({ frequency }))}
      <div className="max-sm:hidden" />
      <Field
        label={m.medication_start()}
        type="date"
        value={form.startDate}
        onChange={(e) => set({ startDate: e.target.value })}
      />
      <Field
        label={m.medication_end()}
        type="date"
        min={form.startDate}
        value={form.endDate}
        onChange={(e) => set({ endDate: e.target.value })}
      />
      {select(m.medication_effect(), form.effect, effects, (effect) => set({ effect }))}
      {range === undefined ? (
        <div className="max-sm:hidden" />
      ) : (
        <Field
          label={form.effect === 'fixed' ? m.medication_effect_value_fixed() : m.medication_effect_value_percent()}
          type="number"
          inputMode="decimal"
          min={range[0]}
          max={range[1]}
          step="any"
          value={form.effectValue}
          onChange={(e) => set({ effectValue: e.target.value })}
        />
      )}
      <p className="text-small text-muted sm:col-span-2">{m.medication_effect_hint()}</p>
      {typeof state === 'object' && (
        <p role="alert" className="text-danger sm:col-span-2">
          {state.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className={primaryButton} disabled={!hydrated || state === 'pending'}>
          {m.medication_save()}
        </button>
        <button type="button" className={secondaryButton} onClick={onCancel}>
          {m.medication_cancel()}
        </button>
      </div>
    </form>
  );
}
