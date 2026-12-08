import type { PrivacyZone } from '@enduva/api-client';
import {
  PRIVACY_ZONE_MAX_LABEL_LENGTH,
  PRIVACY_ZONE_MAX_PER_USER,
  PRIVACY_ZONE_MAX_RADIUS_M,
  PRIVACY_ZONE_MIN_RADIUS_M,
  PrivacyZoneCreate,
  type PrivacyZoneUpdate,
} from '@enduva/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { card, Field, formText, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import {
  addPrivacyZone,
  editPrivacyZone,
  type PrivacyZoneCreateResult,
  type PrivacyZoneDeleteResult,
  type PrivacyZoneUpdateResult,
  removePrivacyZone,
} from './privacy-zones.functions';
import { privacyZonesQuery } from './queries';

const DEFAULT_RADIUS_M = 300;
const dangerGhostButton =
  'inline-flex items-center justify-center rounded-md border border-danger px-3 py-1.5 text-small font-semibold text-danger hover:bg-danger hover:text-surface disabled:cursor-not-allowed disabled:opacity-60';

export type ParsedPrivacyZone = { readonly ok: true; readonly data: PrivacyZoneCreate } | { readonly ok: false };

/** Parses and validates privacy zone form fields against the shared `@enduva/contracts` schema. */
export function parsePrivacyZoneForm(form: FormData): ParsedPrivacyZone {
  const label = formText(form, 'label').trim();
  const latRaw = formText(form, 'centerLat').trim();
  const lngRaw = formText(form, 'centerLng').trim();
  const radiusRaw = formText(form, 'radiusM').trim();
  if (latRaw === '' || lngRaw === '' || radiusRaw === '') return { ok: false };
  const centerLat = Number(latRaw);
  const centerLng = Number(lngRaw);
  const radiusM = Number(radiusRaw);
  const parsed = PrivacyZoneCreate.safeParse({ label, centerLat, centerLng, radiusM });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false };
}

/** Extracts only the fields changed relative to `current` for `PATCH /v1/privacy-zones/{id}`. */
export function privacyZonePatch(next: PrivacyZoneCreate, current: PrivacyZone): Partial<PrivacyZoneUpdate> {
  const patch: Partial<PrivacyZoneUpdate> = {};
  if (next.label !== current.label) patch.label = next.label;
  if (next.centerLat !== current.centerLat) patch.centerLat = next.centerLat;
  if (next.centerLng !== current.centerLng) patch.centerLng = next.centerLng;
  if (next.radiusM !== current.radiusM) patch.radiusM = next.radiusM;
  return patch;
}

type Feedback =
  | { readonly kind: 'status'; readonly message: 'created' | 'saved' | 'deleted' }
  | { readonly kind: 'error'; readonly message: 'invalid' | 'limit_reached' | 'not_found' | 'unavailable' };

/**
 * Privacy zones management card on `/profile` (task 1.10b, #47).
 * Allows listing, creating, editing and deleting circular privacy zones excluded from shared routes and previews.
 */
export function PrivacyZonesSection({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const query = privacyZonesQuery(userId);
  // The page's loader fetched them on entering: no second fetch while it hydrates (see the consents in profile.tsx).
  const zonesQuery = useQuery({ ...query, staleTime: 30_000 });
  const zones = Array.isArray(zonesQuery.data) ? zonesQuery.data : [];

  // Editing keeps the zone as it was when the form opened: the uncontrolled fields start from it, so Save compares
  // against it and a refetch in between (another tab) is never reverted by unchanged fields.
  const [mode, setMode] = useState<'idle' | 'create' | { readonly editId: string; readonly snapshot: PrivacyZone }>(
    'idle',
  );
  const [pending, setPending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  // Each row's Delete button, so cancelling the confirmation can hand keyboard focus back to it.
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const [feedback, setFeedback] = useState<Feedback>();

  const atLimit = zones.length >= PRIVACY_ZONE_MAX_PER_USER;

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parsePrivacyZoneForm(new FormData(event.currentTarget));
    if (!parsed.ok) {
      setFeedback({ kind: 'error', message: 'invalid' });
      return;
    }
    setPending(true);
    setFeedback(undefined);
    const result = await addPrivacyZone({ data: { userId, zone: parsed.data } }).catch((): PrivacyZoneCreateResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setPending(false);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
      if (result.error === 'account_changed') return window.location.reload();
      setFeedback({ kind: 'error', message: result.error });
      return;
    }
    queryClient.setQueryData(query.queryKey, (current) =>
      Array.isArray(current) ? [...current, result.zone] : [result.zone],
    );
    void queryClient.invalidateQueries({ queryKey: query.queryKey });
    setMode('idle');
    setFeedback({ kind: 'status', message: 'created' });
  }

  async function onUpdate(event: FormEvent<HTMLFormElement>, zone: PrivacyZone) {
    event.preventDefault();
    const parsed = parsePrivacyZoneForm(new FormData(event.currentTarget));
    if (!parsed.ok) {
      setFeedback({ kind: 'error', message: 'invalid' });
      return;
    }
    const patch = privacyZonePatch(parsed.data, zone);
    if (Object.keys(patch).length === 0) {
      setMode('idle');
      setFeedback({ kind: 'status', message: 'saved' });
      return;
    }
    setPending(true);
    setFeedback(undefined);
    const result = await editPrivacyZone({
      data: { userId, zoneId: zone.id, patch },
    }).catch((): PrivacyZoneUpdateResult => ({ ok: false, error: 'unavailable' }));
    setPending(false);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
      if (result.error === 'account_changed') return window.location.reload();
      if (result.error === 'not_found') void queryClient.invalidateQueries({ queryKey: query.queryKey });
      setFeedback({ kind: 'error', message: result.error });
      return;
    }
    queryClient.setQueryData(query.queryKey, (current) =>
      Array.isArray(current) ? current.map((item) => (item.id === zone.id ? result.zone : item)) : [result.zone],
    );
    void queryClient.invalidateQueries({ queryKey: query.queryKey });
    setMode('idle');
    setFeedback({ kind: 'status', message: 'saved' });
  }

  async function onDelete(zoneId: string) {
    setConfirmDeleteId(null);
    setDeletingId(zoneId);
    setFeedback(undefined);
    const result = await removePrivacyZone({ data: { userId, zoneId } }).catch((): PrivacyZoneDeleteResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setDeletingId(null);
    if (!result.ok) {
      if (result.error === 'signed_out') return window.location.assign('/sign-in?redirect=%2Fprofile');
      if (result.error === 'account_changed') return window.location.reload();
      if (result.error === 'not_found') {
        queryClient.setQueryData(query.queryKey, (current) =>
          Array.isArray(current) ? current.filter((item) => item.id !== zoneId) : current,
        );
      }
      setFeedback({ kind: 'error', message: result.error });
      return;
    }
    queryClient.setQueryData(query.queryKey, (current) =>
      Array.isArray(current) ? current.filter((item) => item.id !== zoneId) : current,
    );
    void queryClient.invalidateQueries({ queryKey: query.queryKey });
    if (typeof mode === 'object' && mode.editId === zoneId) setMode('idle');
    setFeedback({ kind: 'status', message: 'deleted' });
  }

  const errorText = {
    invalid: () =>
      m.privacy_zones_error_invalid({
        min: String(PRIVACY_ZONE_MIN_RADIUS_M),
        max: String(PRIVACY_ZONE_MAX_RADIUS_M),
      }),
    limit_reached: () => m.privacy_zones_error_limit({ max: String(PRIVACY_ZONE_MAX_PER_USER) }),
    not_found: () => m.privacy_zones_error_not_found(),
    unavailable: () => m.privacy_zones_error_unavailable(),
  };

  const statusText = {
    created: m.privacy_zones_created,
    saved: m.privacy_zones_saved,
    deleted: m.privacy_zones_deleted,
  };

  return (
    <section aria-labelledby="privacy-zones-title" className={`${card} flex flex-col gap-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="privacy-zones-title" className="text-lead">
            {m.privacy_zones_title()}
          </h2>
          <span className="rounded-pill bg-surface-muted px-2.5 py-0.5 text-caption font-semibold text-muted tabular-nums">
            {m.privacy_zones_count({ count: String(zones.length), max: String(PRIVACY_ZONE_MAX_PER_USER) })}
          </span>
        </div>
        {mode !== 'create' && (
          <button
            type="button"
            className={secondaryButton}
            disabled={!hydrated || pending || atLimit}
            onClick={() => {
              setFeedback(undefined);
              setMode('create');
            }}
          >
            {m.privacy_zones_add()}
          </button>
        )}
      </div>

      <p className="text-small text-muted">{m.privacy_zones_intro()}</p>

      {atLimit && (
        <p className="text-small text-muted">
          {m.privacy_zones_limit_reached({ max: String(PRIVACY_ZONE_MAX_PER_USER) })}
        </p>
      )}

      {zonesQuery.isError && (
        <p role="alert" className="text-small font-semibold text-danger">
          {m.privacy_zones_error_unavailable()}
        </p>
      )}

      {feedback?.kind === 'status' && (
        <p role="status" className="text-small font-semibold text-success">
          {statusText[feedback.message]()}
        </p>
      )}
      {feedback?.kind === 'error' && (
        <p role="alert" className="text-small font-semibold text-danger">
          {errorText[feedback.message]()}
        </p>
      )}

      {mode === 'create' && (
        <PrivacyZoneForm
          submitLabel={m.privacy_zones_create()}
          pending={pending}
          hydrated={hydrated}
          onSubmit={(event) => void onCreate(event)}
          onCancel={() => {
            setFeedback(undefined);
            setMode('idle');
          }}
        />
      )}

      {zones.length === 0 && mode !== 'create' ? (
        <p className="rounded-md border border-border bg-surface-muted p-4 text-small text-muted">
          {m.privacy_zones_empty()}
        </p>
      ) : (
        zones.length > 0 && (
          <ul className="flex flex-col gap-3">
            {zones.map((zone) => {
              const isEditing = typeof mode === 'object' && mode.editId === zone.id;
              const isDeleting = deletingId === zone.id;
              const isConfirmingDelete = confirmDeleteId === zone.id;
              return (
                <li
                  key={zone.id}
                  className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-3 sm:p-4"
                >
                  {isEditing ? (
                    <PrivacyZoneForm
                      initial={mode.snapshot}
                      submitLabel={m.privacy_zones_save()}
                      pending={pending}
                      hydrated={hydrated}
                      onSubmit={(event) => void onUpdate(event, mode.snapshot)}
                      onCancel={() => {
                        setFeedback(undefined);
                        setMode('idle');
                      }}
                    />
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-semibold text-text">{zone.label}</span>
                        <span className="text-small text-muted tabular-nums">
                          {zone.centerLat.toFixed(5)}, {zone.centerLng.toFixed(5)} ·{' '}
                          {m.privacy_zones_radius_value({ radius: String(zone.radiusM) })}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className={`${secondaryButton} px-3 py-1.5 text-small`}
                          disabled={!hydrated || pending || isDeleting}
                          onClick={() => {
                            setFeedback(undefined);
                            setConfirmDeleteId(null);
                            setMode({ editId: zone.id, snapshot: zone });
                          }}
                        >
                          {m.privacy_zones_edit()}
                        </button>
                        <button
                          type="button"
                          ref={(button) => {
                            if (button === null) deleteButtons.current.delete(zone.id);
                            else deleteButtons.current.set(zone.id, button);
                          }}
                          className={dangerGhostButton}
                          disabled={!hydrated || pending || isDeleting || isConfirmingDelete}
                          onClick={() => {
                            setFeedback(undefined);
                            setConfirmDeleteId(zone.id);
                          }}
                        >
                          {m.privacy_zones_delete()}
                        </button>
                      </div>
                    </div>
                  )}
                  {isConfirmingDelete && !isEditing && (
                    <PrivacyZoneDeleteConfirm
                      zone={zone}
                      pending={isDeleting}
                      onConfirm={() => void onDelete(zone.id)}
                      onCancel={() => {
                        // Re-enable the Delete button first: a disabled button can't take focus.
                        flushSync(() => setConfirmDeleteId(null));
                        deleteButtons.current.get(zone.id)?.focus();
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}
    </section>
  );
}

/**
 * Asks before a zone is deleted: it names the zone and warns that existing public links with routes may then show
 * the locations it hid. Only the confirm button sends the DELETE. It opens with focus on Cancel, the safe choice, since
 * the Delete button that opened it is disabled meanwhile.
 */
export function PrivacyZoneDeleteConfirm({
  zone,
  pending,
  onConfirm,
  onCancel,
}: Readonly<{ zone: PrivacyZone; pending: boolean; onConfirm: () => void; onCancel: () => void }>) {
  const titleId = `privacy-zone-delete-${zone.id}`;
  return (
    <div
      role="alertdialog"
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-md border border-danger bg-surface p-3 text-small"
    >
      <p id={titleId} className="font-semibold">
        {m.privacy_zones_delete_confirm_title({ label: zone.label })}
      </p>
      <p className="text-muted">{m.privacy_zones_delete_confirm_text()}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} disabled={pending} onClick={onCancel} autoFocus>
          {m.privacy_zones_cancel()}
        </button>
        <button type="button" className={dangerGhostButton} disabled={pending} onClick={onConfirm}>
          {m.privacy_zones_delete_confirm()}
        </button>
      </div>
    </div>
  );
}

function PrivacyZoneForm({
  initial,
  submitLabel,
  pending,
  hydrated,
  onSubmit,
  onCancel,
}: Readonly<{
  initial?: PrivacyZone;
  submitLabel: string;
  pending: boolean;
  hydrated: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}>) {
  return (
    <form
      method="post"
      className="flex flex-col gap-4 rounded-md border border-border bg-surface p-4"
      onSubmit={onSubmit}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field
          label={m.privacy_zones_field_label()}
          name="label"
          required
          maxLength={PRIVACY_ZONE_MAX_LABEL_LENGTH}
          placeholder={m.privacy_zones_field_label_placeholder()}
          defaultValue={initial?.label ?? ''}
        />
        <Field
          label={m.privacy_zones_field_radius()}
          name="radiusM"
          type="number"
          inputMode="numeric"
          required
          min={PRIVACY_ZONE_MIN_RADIUS_M}
          max={PRIVACY_ZONE_MAX_RADIUS_M}
          step={1}
          hint={m.privacy_zones_field_radius_hint({
            min: String(PRIVACY_ZONE_MIN_RADIUS_M),
            max: String(PRIVACY_ZONE_MAX_RADIUS_M),
          })}
          defaultValue={initial?.radiusM ?? DEFAULT_RADIUS_M}
        />
        <Field
          label={m.privacy_zones_field_lat()}
          name="centerLat"
          type="number"
          inputMode="decimal"
          required
          min={-90}
          max={90}
          step="any"
          defaultValue={initial?.centerLat ?? ''}
        />
        <Field
          label={m.privacy_zones_field_lng()}
          name="centerLng"
          type="number"
          inputMode="decimal"
          required
          min={-180}
          max={180}
          step="any"
          defaultValue={initial?.centerLng ?? ''}
        />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} disabled={pending} onClick={onCancel}>
          {m.privacy_zones_cancel()}
        </button>
        <button type="submit" className={primaryButton} disabled={!hydrated || pending}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
