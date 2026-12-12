import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { box } from '../activities/ui';
import { secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import {
  type ActivitySharedOutcome,
  type ActivityShareRevokeResult,
  revokeActivityShare,
} from './activity-share.functions';
import { activitySharedQuery } from './queries';

/**
 * Revoking an activity's public share link where the share panel isn't offered: without the health-data consent,
 * when the activity itself stays hidden. Both reading the link's state and revoking it work without the consent. It
 * reads only whether a link exists, not the link or its settings. Renders nothing unless the activity has a link.
 */
export function RevokeShareCard({ userId, activityId }: Readonly<{ userId: string; activityId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const shareQuery = activitySharedQuery(userId, activityId);
  const state = useQuery(shareQuery).data;
  const [step, setStep] = useState<'idle' | 'pending' | 'revoked' | 'failed'>('idle');

  async function revoke() {
    setStep('pending');
    const result = await revokeActivityShare({ data: { userId, activityId } }).catch((): ActivityShareRevokeResult => ({
      ok: false,
      error: 'unavailable',
    }));
    if (!result.ok && result.error === 'signed_out')
      return window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activityId}`)}`);
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    if (!result.ok && result.error !== 'not_found') return setStep('failed');
    queryClient.setQueryData(shareQuery.queryKey, (): ActivitySharedOutcome => ({ shared: false }));
    void queryClient.invalidateQueries({ queryKey: ['activities', userId, 'index'] });
    void queryClient.invalidateQueries({ queryKey: ['activities', userId, 'share', activityId] });
    setStep('revoked');
  }

  if (step === 'revoked')
    return (
      <p role="status" className={`${box} p-4`}>
        {m.activity_share_revoked()}
      </p>
    );
  if (typeof state !== 'object' || state === null || !state.shared) return null;
  return (
    <section
      aria-labelledby="activity-revoke-title"
      className={`${box} flex flex-wrap items-center justify-between gap-4 p-4 lg:p-6`}
    >
      <div className="flex flex-col gap-1">
        <h2 id="activity-revoke-title" className="text-lead">
          {m.activity_share_revoke_title()}
        </h2>
        <p className="text-small text-muted">{m.activity_share_revoke_text()}</p>
        {step === 'failed' && (
          <p role="alert" className="text-small text-danger">
            {m.activity_share_error_unavailable()}
          </p>
        )}
      </div>
      <button
        type="button"
        className={secondaryButton}
        disabled={!hydrated || step === 'pending'}
        onClick={() => void revoke()}
      >
        {m.activity_share_revoke()}
      </button>
    </section>
  );
}
