import type { ActivityShare } from '@enduva/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { box } from '../activities/ui';
import { controlClass, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import {
  type ActivityShareOutcome,
  type ActivitySharePreviewResult,
  type ActivityShareRevokeResult,
  type ActivityShareSaveResult,
  fetchActivitySharePreview,
  revokeActivityShare,
  saveActivityShare,
} from './activity-share.functions';
import { activityShareQuery } from './queries';
import { RedactedRouteMap } from './RedactedRouteMap';

const dangerButton =
  'inline-flex items-center justify-center rounded-md bg-danger px-4 py-2 font-semibold text-surface disabled:cursor-not-allowed disabled:opacity-60';

export interface ShareDraft {
  readonly includeRoute: boolean;
  readonly includeHeartRate: boolean;
}

export const DEFAULT_SHARE_DRAFT: ShareDraft = {
  includeRoute: false,
  includeHeartRate: false,
};

/** Initial draft from the persisted share, defaulting both route and heart rate to hidden (`false`). */
export function draftFromShare(share: ActivityShare | null): ShareDraft {
  if (share === null) return DEFAULT_SHARE_DRAFT;
  return { includeRoute: share.includeRoute, includeHeartRate: share.includeHeartRate };
}

/**
 * True when saving `draft` would publish the GPS route where it isn't public yet (a new link with route on, or an
 * update that turns route on). Such saves need a successful redacted preview first.
 */
export function needsRoutePreview(share: ActivityShare | null, draft: ShareDraft): boolean {
  return draft.includeRoute && !(share?.includeRoute ?? false);
}

/** True when an existing share differs from the edited toggles and needs an update call. */
export function isShareDirty(share: ActivityShare | null, draft: ShareDraft): boolean {
  if (share === null) return true;
  return share.includeRoute !== draft.includeRoute || share.includeHeartRate !== draft.includeHeartRate;
}

/** Builds the public share URL (`/s/<token>`) with origin when hydrated in the browser. */
export function buildShareUrl(token: string, origin?: string): string {
  const path = `/s/${encodeURIComponent(token)}`;
  return origin !== undefined && origin.length > 0 ? `${origin.replace(/\/$/, '')}${path}` : path;
}

type PanelFeedback =
  | { readonly kind: 'status'; readonly code: 'published' | 'updated' | 'revoked' | 'copied' }
  | { readonly kind: 'error'; readonly code: 'consent_required' | 'unavailable' | 'copy_failed' };

/**
 * Explicit opt-in activity sharing panel (task 1.10b, #47).
 *
 * Route and heart rate default to hidden. Enabling route fetches `POST /v1/activities/{id}/share/preview` and renders
 * ONLY the redacted `segmentPolylines` returned by the API — unredacted GPS coordinates are never passed into this
 * component. Existing shares remain viewable and revocable even when health-data consent is withdrawn.
 */
export function ActivitySharePanel({
  userId,
  activityId,
  styleUrl,
  consentGranted,
  onClose,
}: Readonly<{
  userId: string;
  activityId: string;
  styleUrl: string;
  consentGranted: boolean;
  onClose: () => void;
}>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const shareQueryOpt = activityShareQuery(userId, activityId);
  const shareQuery = useQuery(shareQueryOpt);

  const shareState = shareQuery.data;
  // Draft and save controls stay disabled until the current share state is known; otherwise a Create click on a slow
  // lookup could overwrite an existing link's settings.
  const shareLoaded = shareState !== undefined && shareState !== null && shareState !== 'account_changed';
  const activeShare =
    shareState !== null && shareState !== 'account_changed' && shareState?.status === 'shared'
      ? shareState.share
      : null;

  const activeShareKey =
    activeShare === null
      ? 'none'
      : `${activeShare.token}:${String(activeShare.includeRoute)}:${String(activeShare.includeHeartRate)}`;

  const [draftOverride, setDraftOverride] = useState<{
    readonly baseKey: string;
    readonly draft: ShareDraft;
  } | null>(null);
  const draft = draftOverride?.baseKey === activeShareKey ? draftOverride.draft : draftFromShare(activeShare);

  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [feedback, setFeedback] = useState<PanelFeedback>();

  // Fetch redacted route preview strictly when `includeRoute` is enabled and consent is active.
  const previewQuery = useQuery({
    queryKey: ['activities', userId, 'share-preview', activityId, draft.includeRoute, draft.includeHeartRate],
    queryFn: () =>
      fetchActivitySharePreview({
        data: {
          userId,
          activityId,
          options: { includeRoute: draft.includeRoute, includeHeartRate: draft.includeHeartRate },
        },
      }).catch((): ActivitySharePreviewResult => ({ ok: false, error: 'unavailable' })),
    enabled: hydrated && draft.includeRoute && consentGranted,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  useEffect(() => {
    const result = previewQuery.data;
    if (result === undefined || result.ok) return;
    if (result.error === 'signed_out') {
      window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activityId}`)}`);
    } else if (result.error === 'account_changed') {
      window.location.reload();
    }
  }, [activityId, previewQuery.data]);

  async function publishOrUpdate() {
    setSaving(true);
    setFeedback(undefined);
    const wasShared = activeShare !== null;
    const result = await saveActivityShare({
      data: {
        userId,
        activityId,
        options: { includeRoute: draft.includeRoute, includeHeartRate: draft.includeHeartRate },
      },
    }).catch((): ActivityShareSaveResult => ({ ok: false, error: 'unavailable' }));
    setSaving(false);

    if (!result.ok) {
      if (result.error === 'signed_out') {
        return window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activityId}`)}`);
      }
      if (result.error === 'account_changed') return window.location.reload();
      if (result.error === 'consent_required') {
        setFeedback({ kind: 'error', code: 'consent_required' });
      } else {
        setFeedback({ kind: 'error', code: 'unavailable' });
      }
      return;
    }

    queryClient.setQueryData(shareQueryOpt.queryKey, (): ActivityShareOutcome => ({
      status: 'shared',
      share: result.share,
    }));
    void queryClient.invalidateQueries({ queryKey: shareQueryOpt.queryKey });
    setDraftOverride(null);
    setFeedback({ kind: 'status', code: wasShared ? 'updated' : 'published' });
  }

  async function revoke() {
    setRevoking(true);
    setFeedback(undefined);
    const result = await revokeActivityShare({ data: { userId, activityId } }).catch((): ActivityShareRevokeResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setRevoking(false);

    if (!result.ok) {
      if (result.error === 'signed_out') {
        return window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activityId}`)}`);
      }
      if (result.error === 'account_changed') return window.location.reload();
      if (result.error === 'not_found') {
        queryClient.setQueryData(shareQueryOpt.queryKey, (): ActivityShareOutcome => ({ status: 'not_shared' }));
        void queryClient.invalidateQueries({ queryKey: shareQueryOpt.queryKey });
        setDraftOverride(null);
        setFeedback({ kind: 'status', code: 'revoked' });
        return;
      }
      setFeedback({ kind: 'error', code: 'unavailable' });
      return;
    }

    queryClient.setQueryData(shareQueryOpt.queryKey, (): ActivityShareOutcome => ({ status: 'not_shared' }));
    void queryClient.invalidateQueries({ queryKey: shareQueryOpt.queryKey });
    queryClient.removeQueries({ queryKey: ['activities', userId, 'share-preview', activityId] });
    setDraftOverride(null);
    setFeedback({ kind: 'status', code: 'revoked' });
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setFeedback({ kind: 'status', code: 'copied' });
    } catch {
      setFeedback({ kind: 'error', code: 'copy_failed' });
    }
  }

  const shareUrl =
    activeShare === null ? null : buildShareUrl(activeShare.token, hydrated ? window.location.origin : undefined);
  const dirty = isShareDirty(activeShare, draft);
  const previewResult = previewQuery.data;
  const previewLoading = previewQuery.isPending || previewQuery.isFetching;
  const previewReady = !previewLoading && previewResult?.ok === true;
  const previewBlocksSave = needsRoutePreview(activeShare, draft) && !previewReady;
  const controlsDisabled = !hydrated || !shareLoaded || saving || !consentGranted;

  const statusMessages = {
    published: m.activity_share_published,
    updated: m.activity_share_updated,
    revoked: m.activity_share_revoked,
    copied: m.activity_share_copied,
  };
  const errorMessages = {
    consent_required: m.activity_share_error_consent,
    unavailable: m.activity_share_error_unavailable,
    copy_failed: m.activity_share_copy_failed,
  };

  return (
    <section
      aria-labelledby="activity-share-heading"
      className={`${box} flex flex-col gap-5 border-primary p-4 lg:p-6`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="activity-share-heading" className="text-lead">
            {m.activity_share_heading()}
          </h2>
          {activeShare !== null && (
            <span className="inline-flex items-center gap-1.5 rounded-pill bg-surface-muted px-3 py-1 text-caption font-semibold text-primary">
              <span aria-hidden="true" className="size-1.5 rounded-pill bg-primary" />
              {m.activity_share_status_active()}
            </span>
          )}
        </div>
        <button type="button" onClick={onClose} className="text-small font-semibold text-muted hover:text-text">
          {m.activity_share_close()}
        </button>
      </div>

      <p className="text-small text-muted">{m.activity_share_intro()}</p>

      {!consentGranted && (
        <p role="status" className="rounded-md border border-border bg-surface-muted p-3 text-small text-muted">
          {m.activity_share_consent_notice()}{' '}
          <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
            {m.endurance_consent_link()}
          </Link>
        </p>
      )}

      {activeShare !== null && shareUrl !== null && (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-muted p-4">
          <label htmlFor="activity-share-url" className="text-small font-semibold text-text">
            {m.activity_share_link_label()}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="activity-share-url"
              type="text"
              readOnly
              value={shareUrl}
              onFocus={(event) => event.currentTarget.select()}
              className={`${controlClass} flex-1 font-mono text-small`}
            />
            <button
              type="button"
              className={`${secondaryButton} shrink-0`}
              disabled={!hydrated}
              onClick={() => void copyLink(shareUrl)}
            >
              {m.activity_share_copy()}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <a
              href={`/s/${encodeURIComponent(activeShare.token)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-small font-semibold text-primary underline"
            >
              {m.activity_share_open_public()}
            </a>
            <button
              type="button"
              className={dangerButton}
              disabled={!hydrated || revoking || saving}
              onClick={() => void revoke()}
            >
              {m.activity_share_revoke()}
            </button>
          </div>
        </div>
      )}

      {!shareLoaded ? (
        shareQuery.isError && !shareQuery.isFetching ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-md border border-border bg-surface-muted p-4 text-small text-danger"
          >
            <p>{m.activity_share_state_error()}</p>
            <button type="button" className={secondaryButton} onClick={() => void shareQuery.refetch()}>
              {m.activity_share_retry()}
            </button>
          </div>
        ) : (
          <p role="status" className="rounded-md border border-border bg-surface-muted p-4 text-small text-muted">
            {m.activity_share_state_loading()}
          </p>
        )
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="flex flex-col gap-4 lg:col-span-5">
            <label className="flex items-start justify-between gap-4 border-b border-border pb-3">
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-label font-semibold text-text">{m.activity_share_include_route()}</span>
                <span className="text-small text-muted">{m.activity_share_include_route_hint()}</span>
                <Link
                  to="/profile"
                  hash="privacy-zones-title"
                  className="self-start text-caption font-semibold text-primary underline"
                >
                  {m.activity_share_manage_zones()}
                </Link>
              </span>
              <input
                type="checkbox"
                checked={draft.includeRoute}
                disabled={controlsDisabled}
                onChange={(event) => {
                  setFeedback(undefined);
                  setDraftOverride({
                    baseKey: activeShareKey,
                    draft: { ...draft, includeRoute: event.currentTarget.checked },
                  });
                }}
                className="mt-1 size-5 shrink-0 accent-primary"
              />
            </label>

            <label className="flex items-start justify-between gap-4 border-b border-border pb-3">
              <span className="flex min-w-0 flex-col gap-1">
                <span className="text-label font-semibold text-text">{m.activity_share_include_hr()}</span>
                <span className="text-small text-muted">{m.activity_share_include_hr_hint()}</span>
              </span>
              <input
                type="checkbox"
                checked={draft.includeHeartRate}
                disabled={controlsDisabled}
                onChange={(event) => {
                  setFeedback(undefined);
                  setDraftOverride({
                    baseKey: activeShareKey,
                    draft: { ...draft, includeHeartRate: event.currentTarget.checked },
                  });
                }}
                className="mt-1 size-5 shrink-0 accent-primary"
              />
            </label>

            {feedback?.kind === 'status' && (
              <p role="status" className="text-small font-semibold text-success">
                {statusMessages[feedback.code]()}
              </p>
            )}
            {feedback?.kind === 'error' && (
              <p role="alert" className="text-small font-semibold text-danger">
                {errorMessages[feedback.code]()}
              </p>
            )}

            <div className="flex flex-wrap gap-3 pt-1">
              <button
                type="button"
                className={primaryButton}
                disabled={controlsDisabled || revoking || previewBlocksSave || (activeShare !== null && !dirty)}
                onClick={() => void publishOrUpdate()}
              >
                {activeShare === null ? m.activity_share_publish() : m.activity_share_update()}
              </button>
            </div>
            {consentGranted && previewBlocksSave && (
              <p className="text-small text-muted">{m.activity_share_preview_required()}</p>
            )}
          </div>

          <div className="flex flex-col gap-3 lg:col-span-7">
            <h3 className="text-label font-semibold text-text">{m.activity_share_preview_title()}</h3>

            {!draft.includeRoute ? (
              <div className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-md border border-border bg-surface-muted p-6 text-center">
                <span className="text-label font-semibold text-text">{m.activity_share_preview_hidden_title()}</span>
                <p className="max-w-sm text-small text-muted">{m.activity_share_preview_hidden_body()}</p>
              </div>
            ) : !consentGranted ? (
              <p className="rounded-md border border-border bg-surface-muted p-4 text-small text-muted">
                {m.activity_share_error_consent()}
              </p>
            ) : previewLoading ? (
              <p role="status" className="rounded-md border border-border bg-surface-muted p-6 text-small text-muted">
                {m.activity_share_preview_loading()}
              </p>
            ) : previewResult === undefined || !previewResult.ok ? (
              <div
                role="alert"
                className="flex flex-col items-start gap-3 rounded-md border border-border bg-surface-muted p-4 text-small text-danger"
              >
                {previewResult?.ok === false && previewResult.error === 'consent_required' ? (
                  <p>{m.activity_share_error_consent()}</p>
                ) : (
                  <>
                    <p>{m.activity_share_preview_error()}</p>
                    <button type="button" className={secondaryButton} onClick={() => void previewQuery.refetch()}>
                      {m.activity_share_retry()}
                    </button>
                  </>
                )}
              </div>
            ) : previewResult.preview.pointCount === 0 ? (
              <p className="rounded-md border border-border bg-surface-muted p-4 text-small text-muted">
                {m.activity_share_preview_no_gps()}
              </p>
            ) : previewResult.preview.segmentPolylines.length === 0 ? (
              <p
                role="status"
                className="rounded-md border border-border bg-surface-muted p-4 text-small font-semibold text-text"
              >
                {m.activity_share_preview_all_redacted()}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                <p role="status" className="text-small text-muted">
                  {previewResult.preview.redactedPointCount > 0
                    ? m.activity_share_preview_summary({
                        redacted: String(previewResult.preview.redactedPointCount),
                        total: String(previewResult.preview.pointCount),
                        segments: String(previewResult.preview.segmentPolylines.length),
                      })
                    : m.activity_share_preview_summary_clean({
                        segments: String(previewResult.preview.segmentPolylines.length),
                      })}
                </p>
                <RedactedRouteMap
                  segmentPolylines={previewResult.preview.segmentPolylines}
                  styleUrl={styleUrl}
                  ariaLabel={m.activity_share_preview_title()}
                  heightClass="h-64 sm:h-72"
                  testId="share-preview-map"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
