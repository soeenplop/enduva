import type { HevyStatus } from '@enduva/api-client';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { card, Field, formText, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import {
  connectHevyAccount,
  disconnectHevyAccount,
  getHevy,
  type HevyConnectResult,
  type HevyDisconnectResult,
} from './hevy.functions';
import { HevyRoutineImportPanel } from './HevyRoutineImport';

/** The Hevy connection of one account, keyed by it so one account's state never renders for another. */
export const hevyQuery = (userId: string) =>
  queryOptions({ queryKey: ['integrations', 'hevy', userId], queryFn: () => getHevy({ data: { userId } }) });

/** What the card says about a connection's sync, most pressing first. */
export type HevySyncState =
  | 'key_invalid'
  | 'consent_required'
  | 'unavailable'
  | 'failed'
  | 'importing'
  | { readonly syncedAt: string };

export function hevySyncState(status: HevyStatus): HevySyncState {
  if (status.syncError === 'invalid_key') return 'key_invalid';
  if (status.consentRequired) return 'consent_required';
  if (status.syncError === 'unavailable') return 'unavailable';
  if (status.syncError === 'internal_error') return 'failed';
  if (status.importedAt === null || status.syncedAt === null) return 'importing';
  return { syncedAt: status.syncedAt };
}

/** Whether the card asks for an API key: to connect, to replace a refused key, or to issue a new webhook token. */
export function hevyKeyFormShown(status: HevyStatus, reconnecting: boolean): boolean {
  return !status.connected || reconnecting || hevySyncState(status) === 'key_invalid';
}

/**
 * Reads the submitted API key and clears the form before anything is sent, so the key never stays in the input,
 * whether Hevy accepts it, refuses it or can't be reached.
 */
export async function submitHevyKey(
  form: Pick<HTMLFormElement, 'reset'>,
  data: FormData,
  connect: (apiKey: string) => Promise<HevyConnectResult>,
): Promise<HevyConnectResult | 'empty'> {
  const apiKey = formText(data, 'apiKey').trim();
  form.reset();
  if (apiKey === '') return 'empty';
  return connect(apiKey).catch((): HevyConnectResult => ({ ok: false, error: 'unavailable' }));
}

type Feedback =
  | { readonly kind: 'status'; readonly message: 'connected' | 'disconnected' }
  | { readonly kind: 'error'; readonly message: 'invalid' | 'key_invalid' | 'unavailable' };

const copyField = 'min-w-0 flex-1 rounded-md border border-border bg-surface-muted px-3 py-2 font-mono text-small';

/**
 * Hevy on `/profile` (#293): connect with a personal Hevy API key, see how the sync is doing, set up Hevy's webhook
 * and disconnect. The webhook token comes only with the connect answer, so it is shown until the page is left.
 */
export function HevySection({ userId }: Readonly<{ userId: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const query = hevyQuery(userId);
  const statusQuery = useQuery({ ...query, staleTime: 30_000 });
  const status = typeof statusQuery.data === 'object' && statusQuery.data !== null ? statusQuery.data : undefined;
  const [pending, setPending] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [authorization, setAuthorization] = useState<string>();
  const [feedback, setFeedback] = useState<Feedback>();

  const leave = (error: 'signed_out' | 'account_changed') =>
    error === 'signed_out' ? window.location.assign('/sign-in?redirect=%2Fprofile') : window.location.reload();

  async function onConnect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setPending(true);
    setFeedback(undefined);
    const result = await submitHevyKey(form, new FormData(form), (apiKey) =>
      connectHevyAccount({ data: { userId, connect: { apiKey } } }),
    );
    setPending(false);
    if (result === 'empty') return setFeedback({ kind: 'error', message: 'invalid' });
    if (!result.ok) {
      if (result.error === 'signed_out' || result.error === 'account_changed') return leave(result.error);
      return setFeedback({ kind: 'error', message: result.error });
    }
    const { webhookAuthorization, ...connected } = result.connection;
    setReconnecting(false);
    setAuthorization(webhookAuthorization);
    queryClient.setQueryData(query.queryKey, connected);
    setFeedback({ kind: 'status', message: 'connected' });
  }

  async function onDisconnect() {
    setPending(true);
    setFeedback(undefined);
    const result = await disconnectHevyAccount({ data: { userId } }).catch((): HevyDisconnectResult => ({
      ok: false,
      error: 'unavailable',
    }));
    setPending(false);
    setConfirmDisconnect(false);
    if (!result.ok) {
      if (result.error !== 'unavailable') return leave(result.error);
      return setFeedback({ kind: 'error', message: 'unavailable' });
    }
    setAuthorization(undefined);
    setReconnecting(false);
    void queryClient.invalidateQueries({ queryKey: query.queryKey });
    setFeedback({ kind: 'status', message: 'disconnected' });
  }

  const errorText = {
    invalid: m.hevy_error_invalid,
    key_invalid: m.hevy_error_key_invalid,
    unavailable: m.hevy_error_unavailable,
  };
  const statusText = { connected: m.hevy_connected_notice, disconnected: m.hevy_disconnected_notice };

  return (
    <section aria-labelledby="hevy-title" className={`${card} flex flex-col gap-4`}>
      <h2 id="hevy-title" className="text-lead">
        {m.hevy_title()}
      </h2>
      <p className="text-small text-muted">{m.hevy_intro()}</p>

      {statusQuery.isError && (
        <p role="alert" className="text-small font-semibold text-danger">
          {m.hevy_error_unavailable()}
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

      {status !== undefined && status.connected && <SyncLine status={status} />}

      {status !== undefined && hevyKeyFormShown(status, reconnecting) && (
        <form className="flex flex-col gap-3" onSubmit={(event) => void onConnect(event)}>
          <Field
            label={m.hevy_api_key_label()}
            hint={m.hevy_api_key_hint()}
            name="apiKey"
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            required
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primaryButton} disabled={!hydrated || pending}>
              {status.connected ? m.hevy_reconnect() : m.hevy_connect()}
            </button>
            {reconnecting && (
              <button
                type="button"
                className={secondaryButton}
                disabled={pending}
                onClick={() => setReconnecting(false)}
              >
                {m.hevy_cancel()}
              </button>
            )}
          </div>
        </form>
      )}

      {status?.connected === true && status.webhookUrl !== null && (
        <div className="flex flex-col gap-2">
          <h3 className="font-semibold">{m.hevy_webhook_title()}</h3>
          <p className="text-small text-muted">{m.hevy_webhook_intro()}</p>
          <CopyRow label={m.hevy_webhook_url()} value={status.webhookUrl} />
          {authorization === undefined ? (
            <>
              {hevyKeyFormShown(status, reconnecting) ? (
                // The key form above is already open (refused key or reconnecting), so point there.
                <p className="text-small text-muted">{m.hevy_webhook_token_hidden_form()}</p>
              ) : (
                <p className="text-small text-muted">{m.hevy_webhook_token_hidden()}</p>
              )}
              {!hevyKeyFormShown(status, reconnecting) && (
                <button
                  type="button"
                  className={`${secondaryButton} self-start`}
                  disabled={!hydrated || pending}
                  onClick={() => {
                    setFeedback(undefined);
                    setConfirmDisconnect(false);
                    setReconnecting(true);
                  }}
                >
                  {m.hevy_new_authorization()}
                </button>
              )}
            </>
          ) : (
            <>
              <CopyRow label={m.hevy_webhook_authorization()} value={authorization} />
              <p className="text-small text-muted">{m.hevy_webhook_token_once()}</p>
            </>
          )}
        </div>
      )}

      {status?.connected === true && hevySyncState(status) !== 'key_invalid' && (
        <HevyRoutineImportPanel userId={userId} />
      )}

      {status?.connected === true &&
        (confirmDisconnect ? (
          <div role="group" aria-label={m.hevy_disconnect()} className="flex flex-col gap-2">
            <p className="text-small">{m.hevy_disconnect_confirm_text()}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primaryButton}
                disabled={!hydrated || pending}
                onClick={() => void onDisconnect()}
              >
                {m.hevy_disconnect()}
              </button>
              <button
                type="button"
                className={secondaryButton}
                disabled={pending}
                onClick={() => setConfirmDisconnect(false)}
              >
                {m.hevy_cancel()}
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className={`${secondaryButton} self-start`}
            disabled={!hydrated || pending}
            onClick={() => {
              setFeedback(undefined);
              setConfirmDisconnect(true);
            }}
          >
            {m.hevy_disconnect()}
          </button>
        ))}
    </section>
  );
}

function SyncLine({ status }: Readonly<{ status: HevyStatus }>) {
  const state = hevySyncState(status);
  if (typeof state === 'object') {
    const time = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(state.syncedAt),
    );
    return <p className="text-small">{m.hevy_synced({ time })}</p>;
  }
  const text = {
    key_invalid: m.hevy_state_key_invalid,
    consent_required: m.hevy_state_consent_required,
    unavailable: m.hevy_state_unavailable,
    failed: m.hevy_state_failed,
    importing: m.hevy_state_importing,
  }[state];
  const alert = state === 'key_invalid' || state === 'consent_required';
  return (
    <p role={alert ? 'alert' : 'status'} className={`text-small ${alert ? 'font-semibold text-danger' : ''}`}>
      {text()}
    </p>
  );
}

function CopyRow({ label, value }: Readonly<{ label: string; value: string }>) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-small font-semibold">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        <input readOnly value={value} aria-label={label} className={copyField} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className={`${secondaryButton} px-3 py-1.5 text-small`}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? m.hevy_copied() : m.hevy_copy()}
        </button>
      </div>
    </div>
  );
}
