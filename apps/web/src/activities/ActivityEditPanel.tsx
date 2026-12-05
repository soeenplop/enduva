import type { Activity, ActivityUpdate } from '@enduva/api-client';
import { activitySports } from '@enduva/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import {
  controlClass,
  Field,
  formText,
  primaryButton,
  secondaryButton,
  selectControl,
  useHydrated,
} from '../components/form';
import { m } from '../paraglide/messages.js';
import { type ActivityDetail, type ActivitySave, updateActivityDetail } from './detail.functions';
import type { ActivitySport } from './model';
import { activityDetailQuery } from './queries';
import { box, sportName } from './ui';

const RPE_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

const textareaClass = 'min-w-0 rounded-md border border-border bg-surface px-3 py-2';

/** Only the fields the form changed; emptied optional fields become `null` (cleared). */
export function activityChanges(form: FormData, current: Activity): ActivityUpdate {
  const text = (name: string) => formText(form, name).trim();
  const optional = (name: string) => text(name) || null;
  const rpeRaw = text('rpe');
  const rpe = rpeRaw === '' ? null : Number(rpeRaw);
  const next = {
    sport: text('sport') as ActivitySport,
    title: optional('title'),
    description: optional('description'),
    privateNotes: optional('privateNotes'),
    rpe,
  };
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => current[key as keyof typeof next] !== value),
  ) as ActivityUpdate;
}

type SaveStatus = 'saved' | 'conflict' | 'invalid' | 'consent_required' | 'unavailable';

/** Collapsible metadata editor (`PATCH /v1/activities/{id}` with `If-Match` ETag conflict handling). */
export function ActivityEditPanel({
  userId,
  detail,
  consentGranted,
  onClose,
}: Readonly<{
  userId: string;
  detail: ActivityDetail;
  consentGranted: boolean;
  onClose: () => void;
}>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<SaveStatus>();
  const { activity } = detail;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const patch = activityChanges(new FormData(event.currentTarget), activity);
    if (Object.keys(patch).length === 0) {
      setStatus('saved');
      return;
    }
    setPending(true);
    const saved = await updateActivityDetail({
      data: { userId, activityId: activity.id, etag: detail.etag, patch },
    }).catch((): ActivitySave => ({ ok: false, error: 'unavailable' }));
    setPending(false);

    if (saved.ok) {
      queryClient.setQueryData(activityDetailQuery(userId, activity.id).queryKey, saved.detail);
      void queryClient.invalidateQueries({ queryKey: ['activities', userId, 'pages'] });
      void queryClient.invalidateQueries({ queryKey: ['activities', userId, 'range'] });
      void queryClient.invalidateQueries({ queryKey: ['activities', userId, 'records'] });
      setStatus('saved');
      return;
    }
    if (saved.error === 'signed_out') {
      return window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activity.id}`)}`);
    }
    if (saved.error === 'account_changed') return window.location.reload();
    if (saved.error === 'not_found') {
      queryClient.setQueryData(activityDetailQuery(userId, activity.id).queryKey, 'not_found');
      void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
      return;
    }
    if (saved.error === 'conflict') {
      queryClient.setQueryData(activityDetailQuery(userId, activity.id).queryKey, saved.detail);
    }
    setStatus(saved.error);
  }

  const errorMessage: Record<Exclude<SaveStatus, 'saved'>, () => string> = {
    conflict: m.activity_edit_error_conflict,
    invalid: m.activity_edit_error_invalid,
    consent_required: m.activity_edit_error_consent,
    unavailable: m.activity_edit_error_unavailable,
  };

  return (
    <section aria-labelledby="activity-edit-heading" className={`${box} flex flex-col gap-4 border-primary p-4 lg:p-6`}>
      <div className="flex items-center justify-between gap-4">
        <h2 id="activity-edit-heading" className="text-lead">
          {m.activity_edit_heading()}
        </h2>
        <button type="button" onClick={onClose} className="text-small font-semibold text-muted hover:text-text">
          {m.activity_edit_close()}
        </button>
      </div>

      {!consentGranted && (
        <p role="status" className="rounded-md border border-border bg-surface-muted p-3 text-small text-muted">
          {m.activity_edit_consent_notice()}{' '}
          <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
            {m.endurance_consent_link()}
          </Link>
        </p>
      )}

      {/* Keyed by ETag so a 412 conflict resets the form to the server's latest values. */}
      <form key={detail.etag} method="post" className="flex flex-col gap-4" onSubmit={(event) => void save(event)}>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Field
            label={m.activity_field_title()}
            name="title"
            defaultValue={activity.title ?? ''}
            maxLength={200}
            className={controlClass}
          />
          <Field
            label={m.activity_field_sport()}
            control={(id) => (
              <select id={id} name="sport" defaultValue={activity.sport} className={selectControl}>
                {activitySports.map((sport) => (
                  <option key={sport} value={sport}>
                    {sportName[sport]()}
                  </option>
                ))}
              </select>
            )}
          />
          <Field
            label={m.activity_field_rpe()}
            control={(id) => (
              <select
                id={id}
                name="rpe"
                defaultValue={activity.rpe === null ? '' : String(activity.rpe)}
                className={selectControl}
              >
                <option value="">{m.activity_field_rpe_unset()}</option>
                {RPE_VALUES.map((value) => (
                  <option key={value} value={String(value)}>
                    {value}
                  </option>
                ))}
              </select>
            )}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field
            label={m.activity_field_description()}
            control={(id) => (
              <textarea
                id={id}
                name="description"
                rows={3}
                maxLength={4000}
                defaultValue={activity.description ?? ''}
                className={textareaClass}
              />
            )}
          />
          <Field
            label={m.activity_field_private_notes()}
            control={(id) => (
              <textarea
                id={id}
                name="privateNotes"
                rows={3}
                maxLength={4000}
                defaultValue={activity.privateNotes ?? ''}
                className={textareaClass}
              />
            )}
          />
        </div>

        {status === 'saved' && (
          <p role="status" className="text-small font-semibold text-success">
            {m.activity_edit_saved()}
          </p>
        )}
        {status !== undefined && status !== 'saved' && (
          <p role="alert" className="text-small font-semibold text-danger">
            {errorMessage[status]()}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" className={secondaryButton} disabled={pending} onClick={onClose}>
            {m.activity_edit_cancel()}
          </button>
          <button type="submit" className={primaryButton} disabled={!hydrated || pending || !consentGranted}>
            {m.activity_edit_save()}
          </button>
        </div>
      </form>
    </section>
  );
}
