import type { HevyRoutineImport } from '@enduva/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { type HevyRoutineImportResult, importHevyRoutineList } from './hevy.functions';

type Drop = HevyRoutineImport['dropped'][number]['features'][number];

const dropText: Record<Drop, () => string> = {
  custom_metric: m.hevy_routines_drop_custom_metric,
  folder: m.hevy_routines_drop_folder,
  limits: m.hevy_routines_drop_limits,
};

/** The summary's lines: the counts, then each routine left alone, then each with features left out. */
export function routineImportLines(summary: HevyRoutineImport) {
  return {
    counts: m.hevy_routines_counts({
      created: summary.created,
      updated: summary.updated,
      unchanged: summary.unchanged,
    }),
    skipped: summary.skipped.map(({ name, reason }) =>
      reason === 'edited' ? m.hevy_routines_skipped_edited({ name }) : m.hevy_routines_skipped_deleted({ name }),
    ),
    dropped: summary.dropped.map(({ name, features }) =>
      m.hevy_routines_dropped({ name, features: features.map((feature) => dropText[feature]()).join(', ') }),
    ),
  };
}

const errorText = {
  not_connected: m.hevy_routines_error_not_connected,
  too_many: m.hevy_routines_error_too_many,
  key_invalid: m.hevy_state_key_invalid,
  unavailable: m.hevy_error_unavailable,
};

/** "Import routines from Hevy" in the Hevy card (#487): a manual import, with a summary of what it did. */
export function HevyRoutineImportPanel({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<HevyRoutineImportResult>();

  async function onImport() {
    setPending(true);
    setResult(undefined);
    const outcome = await importHevyRoutineList({ data: { userId } }).catch((): HevyRoutineImportResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setPending(false);
    if (!outcome.ok && outcome.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
    if (!outcome.ok && outcome.error === 'account_changed') return window.location.reload();
    setResult(outcome);
    if (outcome.ok) void queryClient.invalidateQueries({ queryKey: ['routines', userId] });
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">{m.hevy_routines_title()}</h3>
      <p className="text-small text-muted">{m.hevy_routines_intro()}</p>
      <button
        type="button"
        className={`${secondaryButton} self-start`}
        disabled={!hydrated || pending}
        onClick={() => void onImport()}
      >
        {pending ? m.hevy_routines_importing() : m.hevy_routines_import()}
      </button>
      {result?.ok === false && result.error in errorText && (
        <p role="alert" className="text-small font-semibold text-danger">
          {errorText[result.error as keyof typeof errorText]()}
        </p>
      )}
      {result?.ok === true && <Summary summary={result.summary} />}
    </div>
  );
}

function Summary({ summary }: Readonly<{ summary: HevyRoutineImport }>) {
  const lines = routineImportLines(summary);
  return (
    <div role="status" className="flex flex-col gap-2 text-small">
      <p className="font-semibold text-success">{lines.counts}</p>
      {lines.skipped.length > 0 && (
        <div>
          <p className="font-semibold">{m.hevy_routines_skipped_title()}</p>
          <ul className="list-disc pl-5">
            {lines.skipped.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {lines.dropped.length > 0 && (
        <div>
          <p className="font-semibold">{m.hevy_routines_dropped_title()}</p>
          <ul className="list-disc pl-5">
            {lines.dropped.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
