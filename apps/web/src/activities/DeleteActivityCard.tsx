import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { type ActivityDeleteResult, deleteActivityDetail } from './detail.functions';
import { activityDetailQuery } from './queries';
import { box } from './ui';

const dangerButton =
  'inline-flex items-center justify-center rounded-md bg-danger px-4 py-2 font-semibold text-surface disabled:cursor-not-allowed disabled:opacity-60';

/** Two-step activity deletion (`DELETE /v1/activities/{id}`). Works even after withdrawing health-data consent. */
export function DeleteActivityCard({ userId, activityId }: Readonly<{ userId: string; activityId: string }>) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const [step, setStep] = useState<'idle' | 'confirm' | 'pending' | 'failed'>('idle');

  async function confirm() {
    setStep('pending');
    const result = await deleteActivityDetail({ data: { userId, activityId } }).catch((): ActivityDeleteResult => ({
      ok: false,
      error: 'unavailable',
    }));
    if (!result.ok && result.error === 'signed_out') {
      return window.location.assign(`/sign-in?redirect=${encodeURIComponent(`/endurance/${activityId}`)}`);
    }
    if (!result.ok && result.error === 'account_changed') return window.location.reload();
    if (!result.ok && result.error !== 'not_found') {
      setStep('failed');
      return;
    }
    queryClient.removeQueries({ queryKey: activityDetailQuery(userId, activityId).queryKey });
    void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
    await navigate({ to: '/endurance' });
  }

  return (
    <section aria-labelledby="activity-delete-title" className={`${box} flex flex-col gap-3 border-danger p-4 lg:p-6`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="activity-delete-title" className="text-lead text-danger">
            {m.activity_delete_title()}
          </h2>
          <p className="text-small text-muted">{m.activity_delete_text()}</p>
        </div>
        {step === 'idle' && (
          <button type="button" className={dangerButton} disabled={!hydrated} onClick={() => setStep('confirm')}>
            {m.activity_delete_start()}
          </button>
        )}
      </div>

      {step !== 'idle' && (
        <div className="flex flex-col gap-3 border-t border-border pt-3 text-small">
          <p role="alert" className="font-semibold">
            {m.activity_delete_confirm_text()}
          </p>
          {step === 'failed' && <p className="text-danger">{m.activity_delete_error()}</p>}
          <div className="flex flex-wrap gap-3">
            <button type="button" className={dangerButton} disabled={step === 'pending'} onClick={() => void confirm()}>
              {m.activity_delete_confirm()}
            </button>
            <button
              type="button"
              className={secondaryButton}
              disabled={step === 'pending'}
              onClick={() => setStep('idle')}
            >
              {m.activity_delete_cancel()}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
