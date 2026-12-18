import type { ThresholdKey, ThresholdOverride, Thresholds } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { card, Field, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import {
  derivedZoneBoundaries,
  formatThresholdValue,
  parseThresholdOverrideForm,
  speedToClock,
} from './thresholds-format';
import {
  removeThresholdOverride,
  saveThresholdOverride,
  type ThresholdsDeleteResult,
  type ThresholdsSaveResult,
  thresholdsSettingsQuery,
} from './thresholds.functions';

const dangerGhostButton =
  'inline-flex items-center justify-center rounded-md border border-danger px-3 py-1.5 text-small font-semibold text-danger hover:bg-danger hover:text-surface disabled:cursor-not-allowed disabled:opacity-60';

const badgeClass = (isUserSet: boolean) =>
  `rounded-pill px-2 py-0.5 text-caption font-semibold ${
    isUserSet ? 'bg-surface-muted text-primary' : 'bg-surface-muted text-muted'
  }`;

function formatOverrideSummary(override: ThresholdOverride): string {
  const parts: string[] = [];
  if (override.hrMax !== null) parts.push(`${m.thresholds_short_hr_max()} ${Math.round(override.hrMax)} bpm`);
  if (override.hrRest !== null) parts.push(`${m.thresholds_short_hr_rest()} ${Math.round(override.hrRest)} bpm`);
  if (override.lthr !== null) parts.push(`${m.thresholds_short_lthr()} ${Math.round(override.lthr)} bpm`);
  if (override.thresholdSpeedMps !== null)
    parts.push(`${m.thresholds_short_pace()} ${formatThresholdValue('thresholdSpeedMps', override.thresholdSpeedMps)}`);
  if (override.cssMps !== null)
    parts.push(`${m.thresholds_short_css()} ${formatThresholdValue('cssMps', override.cssMps)}`);
  if (override.hrZoneBoundaries !== null) {
    parts.push(`${m.thresholds_short_zones()} ${override.hrZoneBoundaries.map((b) => Math.round(b)).join(' / ')} bpm`);
  }
  return parts.join(' · ');
}

export function ThresholdsContent({
  thresholds,
  hydrated,
  pending,
  deletingDate,
  feedback,
  selectedOverride,
  onSave,
  onSelectOverride,
  onDeleteOverride,
}: Readonly<{
  thresholds: Thresholds;
  hydrated: boolean;
  pending: boolean;
  deletingDate: string | null;
  feedback?: 'saved' | 'deleted' | 'invalid' | 'unavailable';
  selectedOverride?: ThresholdOverride;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onSelectOverride: (override: ThresholdOverride) => void;
  onDeleteOverride: (validFrom: string) => void;
}>) {
  const { values, estimated, overrides, date } = thresholds;
  const activeZones = values.hrZoneBoundaries ?? derivedZoneBoundaries(values.hrMax, values.hrRest);
  const manualZones = overrides.some((row) => row.validFrom <= date && row.hrZoneBoundaries != null);

  const currentItems: readonly { key: ThresholdKey; label: string; value: number | null }[] = [
    { key: 'hrMax', label: m.thresholds_field_hr_max(), value: values.hrMax },
    { key: 'hrRest', label: m.thresholds_field_hr_rest(), value: values.hrRest },
    { key: 'lthr', label: m.thresholds_field_lthr(), value: values.lthr },
    { key: 'thresholdSpeedMps', label: m.thresholds_field_pace(), value: values.thresholdSpeedMps },
    { key: 'cssMps', label: m.thresholds_field_css(), value: values.cssMps },
  ];

  const seed = selectedOverride ?? overrides.find((o) => o.validFrom === date);
  const formKey = seed
    ? `${seed.validFrom}-${seed.hrMax}-${seed.hrRest}-${seed.lthr}-${seed.thresholdSpeedMps}-${seed.cssMps}-${seed.hrZoneBoundaries?.join(',') ?? ''}`
    : `new-${date}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted p-4">
        <h3 className="text-label font-semibold">{m.thresholds_current_title({ date })}</h3>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {currentItems.map((item) => {
            const isEstimated = estimated.includes(item.key);
            return (
              <div key={item.key} className="flex items-center justify-between gap-2 rounded-md bg-surface px-3 py-2">
                <dt className="text-small text-muted">{item.label}</dt>
                <dd className="flex items-center gap-2 text-small font-semibold tabular-nums">
                  {item.value === null ? (
                    <span className="font-normal text-muted">{m.thresholds_unset()}</span>
                  ) : (
                    <>
                      <span>{formatThresholdValue(item.key, item.value)}</span>
                      <span className={badgeClass(!isEstimated)}>
                        {isEstimated ? m.thresholds_badge_estimated() : m.thresholds_badge_user()}
                      </span>
                    </>
                  )}
                </dd>
              </div>
            );
          })}
          <div className="flex items-center justify-between gap-2 rounded-md bg-surface px-3 py-2 sm:col-span-2 lg:col-span-1">
            <dt className="text-small text-muted">{m.activity_hr_zones_title()}</dt>
            <dd className="flex items-center gap-2 text-small font-semibold tabular-nums">
              {activeZones === null ? (
                <span className="font-normal text-muted">{m.thresholds_unset()}</span>
              ) : (
                <>
                  <span>{`${activeZones.join(' / ')} bpm`}</span>
                  <span className={badgeClass(manualZones)}>
                    {manualZones
                      ? m.thresholds_badge_manual()
                      : values.hrZoneBoundaries
                        ? m.thresholds_badge_apple()
                        : m.thresholds_badge_derived()}
                  </span>
                </>
              )}
            </dd>
          </div>
        </dl>
      </div>

      <form key={formKey} method="post" className="flex flex-col gap-4" onSubmit={onSave}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field
            label={m.thresholds_field_valid_from()}
            name="validFrom"
            type="date"
            defaultValue={seed?.validFrom ?? date}
            required
          />
          <Field
            label={m.thresholds_field_hr_max()}
            name="hrMax"
            type="number"
            inputMode="numeric"
            min={60}
            max={250}
            step="any"
            defaultValue={seed?.hrMax ?? ''}
          />
          <Field
            label={m.thresholds_field_hr_rest()}
            name="hrRest"
            type="number"
            inputMode="numeric"
            min={20}
            max={150}
            step="any"
            defaultValue={seed?.hrRest ?? ''}
          />
          <Field
            label={m.thresholds_field_lthr()}
            name="lthr"
            type="number"
            inputMode="numeric"
            min={60}
            max={250}
            step="any"
            defaultValue={seed?.lthr ?? ''}
          />
          <Field
            label={m.thresholds_field_pace()}
            name="thresholdPace"
            placeholder="04:30"
            defaultValue={seed?.thresholdSpeedMps == null ? '' : speedToClock(seed.thresholdSpeedMps, 1000)}
          />
          <Field
            label={m.thresholds_field_css()}
            name="cssPace"
            placeholder="01:45"
            defaultValue={seed?.cssMps == null ? '' : speedToClock(seed.cssMps, 100)}
          />
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-label font-semibold">{m.thresholds_zones_title()}</legend>
          <p className="text-small text-muted">{m.thresholds_zones_hint()}</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Field
              label={m.thresholds_zone_split_1()}
              name="zone1"
              type="number"
              inputMode="numeric"
              min={30}
              max={250}
              step="any"
              defaultValue={seed?.hrZoneBoundaries?.[0] ?? ''}
            />
            <Field
              label={m.thresholds_zone_split_2()}
              name="zone2"
              type="number"
              inputMode="numeric"
              min={30}
              max={250}
              step="any"
              defaultValue={seed?.hrZoneBoundaries?.[1] ?? ''}
            />
            <Field
              label={m.thresholds_zone_split_3()}
              name="zone3"
              type="number"
              inputMode="numeric"
              min={30}
              max={250}
              step="any"
              defaultValue={seed?.hrZoneBoundaries?.[2] ?? ''}
            />
            <Field
              label={m.thresholds_zone_split_4()}
              name="zone4"
              type="number"
              inputMode="numeric"
              min={30}
              max={250}
              step="any"
              defaultValue={seed?.hrZoneBoundaries?.[3] ?? ''}
            />
          </div>
        </fieldset>

        {feedback === 'saved' && (
          <p role="status" className="text-small text-success">
            {m.thresholds_saved()}
          </p>
        )}
        {feedback === 'deleted' && (
          <p role="status" className="text-small text-success">
            {m.thresholds_deleted()}
          </p>
        )}
        {feedback === 'invalid' && (
          <p role="alert" className="text-small text-danger">
            {m.thresholds_error_invalid()}
          </p>
        )}
        {feedback === 'unavailable' && (
          <p role="alert" className="text-small text-danger">
            {m.thresholds_error_unavailable()}
          </p>
        )}

        <button type="submit" className={`${primaryButton} self-start`} disabled={!hydrated || pending}>
          {m.thresholds_save()}
        </button>
      </form>

      {overrides.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <h3 className="text-label font-semibold">{m.thresholds_history_title()}</h3>
          <ul className="flex flex-col gap-2">
            {[...overrides].reverse().map((override) => (
              <li
                key={override.validFrom}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-small"
              >
                <div className="flex flex-col gap-0.5 tabular-nums">
                  <span className="font-semibold">{override.validFrom}</span>
                  <span className="text-muted">{formatOverrideSummary(override)}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className={`${secondaryButton} px-3 py-1.5 text-small`}
                    disabled={!hydrated || pending}
                    onClick={() => onSelectOverride(override)}
                  >
                    {m.thresholds_history_edit()}
                  </button>
                  <button
                    type="button"
                    className={dangerGhostButton}
                    disabled={!hydrated || deletingDate === override.validFrom}
                    onClick={() => onDeleteOverride(override.validFrom)}
                  >
                    {m.thresholds_history_delete()}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * Training thresholds & heart-rate zones settings card on `/profile` (#699, absorbs #339's settings UI).
 * Uses `GET /v1/me/thresholds`, `PUT /v1/me/thresholds/{validFrom}` and `DELETE /v1/me/thresholds/{validFrom}`.
 */
export function ThresholdsSection({
  userId,
  healthData,
}: Readonly<{
  userId: string;
  healthData: boolean;
}>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const query = thresholdsSettingsQuery(userId);
  const thresholdsQuery = useQuery({ ...query, enabled: hydrated && healthData });
  const [pending, setPending] = useState(false);
  const [deletingDate, setDeletingDate] = useState<string | null>(null);
  const [selectedOverride, setSelectedOverride] = useState<ThresholdOverride>();
  const [feedback, setFeedback] = useState<'saved' | 'deleted' | 'invalid' | 'unavailable'>();

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseThresholdOverrideForm(new FormData(event.currentTarget));
    if (!parsed.ok) {
      setFeedback('invalid');
      return;
    }
    setPending(true);
    const result = await saveThresholdOverride({
      data: { userId, validFrom: parsed.validFrom, body: parsed.data },
    }).catch((): ThresholdsSaveResult => ({ ok: false, error: 'unavailable' }));
    setPending(false);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
      if (result.error === 'account_changed') return window.location.reload();
      setFeedback(result.error === 'invalid' ? 'invalid' : 'unavailable');
      return;
    }
    setSelectedOverride(undefined);
    setFeedback('saved');
    await queryClient.invalidateQueries({ queryKey: query.queryKey });
    await queryClient.invalidateQueries({ queryKey: ['training-load', userId] });
  }

  async function onDelete(validFrom: string) {
    setDeletingDate(validFrom);
    const result = await removeThresholdOverride({ data: { userId, validFrom } }).catch((): ThresholdsDeleteResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setDeletingDate(null);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
      if (result.error === 'account_changed') return window.location.reload();
      setFeedback('unavailable');
      return;
    }
    if (selectedOverride?.validFrom === validFrom) setSelectedOverride(undefined);
    setFeedback('deleted');
    await queryClient.invalidateQueries({ queryKey: query.queryKey });
    await queryClient.invalidateQueries({ queryKey: ['training-load', userId] });
  }

  const data = thresholdsQuery.data;
  const thresholds = data?.ok === true ? data.thresholds : undefined;

  return (
    <section id="thresholds" aria-labelledby="thresholds-title" className={`${card} flex flex-col gap-4`}>
      <div className="flex flex-col gap-1">
        <h2 id="thresholds-title" className="text-lead">
          {m.thresholds_title()}
        </h2>
        <p className="text-small text-muted">{m.thresholds_intro()}</p>
      </div>
      {!healthData || (data?.ok === false && data.error === 'consent_required') ? (
        <p className="text-small text-muted">{m.thresholds_consent_required()}</p>
      ) : thresholds !== undefined ? (
        <ThresholdsContent
          thresholds={thresholds}
          hydrated={hydrated}
          pending={pending}
          deletingDate={deletingDate}
          {...(feedback !== undefined ? { feedback } : {})}
          {...(selectedOverride !== undefined ? { selectedOverride } : {})}
          onSave={(event) => void onSave(event)}
          onSelectOverride={setSelectedOverride}
          onDeleteOverride={(validFrom) => void onDelete(validFrom)}
        />
      ) : data?.ok === false ? (
        <p role="alert" className="text-small text-danger">
          {m.thresholds_error_unavailable()}
        </p>
      ) : null}
    </section>
  );
}
