import type { HevyStatus } from '@enduva/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  hevyKeyFormShown,
  hevyQuery,
  HevySection,
  hevySyncState,
  submitHevyKey,
} from '../src/integrations/HevySection';
import { routineImportLines } from '../src/integrations/HevyRoutineImport';
import { m } from '../src/paraglide/messages.js';

const USER = '5f0c4c1e-2a7b-4d3e-9f10-6b8a7c9d0e1f';

function render(status: HevyStatus): string {
  const client = new QueryClient();
  client.setQueryData(hevyQuery(USER).queryKey, status);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(HevySection, { userId: USER })),
  );
}

const connected: HevyStatus = {
  connected: true,
  importedAt: '2026-12-01T10:00:00.000Z',
  syncedAt: '2026-12-07T10:00:00.000Z',
  syncError: null,
  consentRequired: false,
  webhookUrl: 'https://api.enduva.de/v1/integrations/hevy/webhook/0b6e3c8e-6a4f-4f63-9d1f-3a7c1e5b2d10',
};

describe('hevySyncState', () => {
  it('says when the connection last synced', () => {
    expect(hevySyncState(connected)).toEqual({ syncedAt: '2026-12-07T10:00:00.000Z' });
    expect(hevySyncState({ ...connected, importedAt: null, syncedAt: null })).toBe('importing');
  });

  it('puts a refused key first, then the missing consent, then the last failure', () => {
    expect(hevySyncState({ ...connected, syncError: 'invalid_key', consentRequired: true })).toBe('key_invalid');
    expect(hevySyncState({ ...connected, syncError: 'unavailable', consentRequired: true })).toBe('consent_required');
    expect(hevySyncState({ ...connected, syncError: 'unavailable' })).toBe('unavailable');
    expect(hevySyncState({ ...connected, syncError: 'internal_error' })).toBe('failed');
  });
});

describe('HevySection', () => {
  it('asks for the API key while not connected', () => {
    const html = render({ ...connected, connected: false, importedAt: null, syncedAt: null, webhookUrl: null });
    expect(html).toContain('type="password"');
    expect(html).toContain(m.hevy_connect());
    expect(html).not.toContain(m.hevy_disconnect());
  });

  it('shows the sync, the webhook URL without a token, and disconnect once connected', () => {
    const html = render({ ...connected, consentRequired: true });
    expect(html).toContain(m.hevy_state_consent_required().replaceAll('&', '&amp;'));
    expect(html).toContain(connected.webhookUrl);
    expect(html).toContain(m.hevy_webhook_token_hidden());
    expect(html).toContain(m.hevy_disconnect());
    expect(html).not.toContain('type="password"');
  });

  it('offers a new authorization header from a healthy connection, which asks for the key again', () => {
    const html = render(connected);
    expect(html).toContain(m.hevy_new_authorization());
    expect(hevyKeyFormShown(connected, false)).toBe(false);
    expect(hevyKeyFormShown(connected, true)).toBe(true);
    expect(hevyKeyFormShown({ ...connected, syncError: 'invalid_key' }, false)).toBe(true);
    expect(hevyKeyFormShown({ ...connected, connected: false }, false)).toBe(true);
  });

  it('points the header hint at the visible key form when Hevy refuses the stored key', () => {
    const html = render({ ...connected, syncError: 'invalid_key' });
    expect(html).toContain('type="password"');
    expect(html).toContain(m.hevy_webhook_token_hidden_form());
    expect(html).not.toContain(m.hevy_webhook_token_hidden());
    expect(html).not.toContain(m.hevy_new_authorization());
  });

  it('offers the routine import while the key works', () => {
    expect(render(connected)).toContain(m.hevy_routines_import());
    expect(render({ ...connected, syncError: 'invalid_key' })).not.toContain(m.hevy_routines_import());
    expect(
      render({ ...connected, connected: false, importedAt: null, syncedAt: null, webhookUrl: null }),
    ).not.toContain(m.hevy_routines_import());
  });
});

describe('routineImportLines', () => {
  it('sums up the import: counts, routines left alone and features left out', () => {
    const lines = routineImportLines({
      created: 2,
      updated: 1,
      unchanged: 3,
      skipped: [
        { name: 'Push', reason: 'edited' },
        { name: 'Pull', reason: 'deleted' },
      ],
      dropped: [{ name: 'Cardio', features: ['custom_metric', 'folder'] }],
    });
    expect(lines).toEqual({
      counts: m.hevy_routines_counts({ created: 2, updated: 1, unchanged: 3 }),
      skipped: [m.hevy_routines_skipped_edited({ name: 'Push' }), m.hevy_routines_skipped_deleted({ name: 'Pull' })],
      dropped: [
        m.hevy_routines_dropped({
          name: 'Cardio',
          features: `${m.hevy_routines_drop_custom_metric()}, ${m.hevy_routines_drop_folder()}`,
        }),
      ],
    });
  });
});

describe('submitHevyKey', () => {
  const keyForm = (apiKey: string) => {
    const data = new FormData();
    data.set('apiKey', apiKey);
    return { form: { reset: vi.fn() }, data };
  };

  it('clears the key when Hevy refuses it', async () => {
    const { form, data } = keyForm(' hevy-key ');
    const connect = vi.fn(() => Promise.resolve({ ok: false as const, error: 'key_invalid' as const }));
    await expect(submitHevyKey(form, data, connect)).resolves.toEqual({ ok: false, error: 'key_invalid' });
    expect(connect).toHaveBeenCalledWith('hevy-key');
    expect(form.reset).toHaveBeenCalledOnce();
  });

  it('clears the key when the request fails', async () => {
    const { form, data } = keyForm('hevy-key');
    const connect = vi.fn(() => Promise.reject(new Error('network')));
    await expect(submitHevyKey(form, data, connect)).resolves.toEqual({ ok: false, error: 'unavailable' });
    expect(form.reset).toHaveBeenCalledOnce();
  });

  it('sends nothing for an empty key', async () => {
    const { form, data } = keyForm('   ');
    const connect = vi.fn();
    await expect(submitHevyKey(form, data, connect)).resolves.toBe('empty');
    expect(connect).not.toHaveBeenCalled();
  });
});
