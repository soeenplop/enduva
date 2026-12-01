import type { ActivityImport } from '@enduva/api-client';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { box } from '../activities/ui';
import { viewerQuery } from '../auth/queries';
import { secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { PageHeader } from '../components/PageHeader';
import { consentsQuery } from '../consent/queries';
import { resolveConsentGate } from '../imports/consent';
import { ImportHistory } from '../imports/ImportHistory';
import { IMPORT_POLL_MS, importsQuery } from '../imports/queries';
import { isImportPending } from '../imports/upload';
import { UploadPanel } from '../imports/UploadPanel';
import { m } from '../paraglide/messages.js';
import { profileQuery } from '../profile/queries';

export const Route = createFileRoute('/endurance_/upload')({
  beforeLoad: ({ context, location }) => {
    if (context.viewer === null) throw redirect({ to: '/sign-in', search: { redirect: location.href } });
  },
  loader: async ({ context, location }) => {
    const profile = await context.queryClient.ensureQueryData(profileQuery);
    if (profile === null) {
      context.queryClient.setQueryData(viewerQuery.queryKey, null);
      context.queryClient.removeQueries({ queryKey: profileQuery.queryKey });
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
  },
  head: () => ({ meta: [{ title: `${m.import_title()} · ${m.meta_title()}` }] }),
  component: EnduranceUploadPage,
});

function EnduranceUploadPage() {
  const profile = useSuspenseQuery(profileQuery).data;
  useEffect(() => {
    if (profile === null) window.location.assign('/sign-in?redirect=%2Fendurance%2Fupload');
  }, [profile]);
  if (profile === null) return null;
  return <UploadContent key={profile.me.id} userId={profile.me.id} timeZone={profile.me.timeZone} />;
}

const EMPTY_IMPORTS: readonly ActivityImport[] = [];

function UploadContent({ userId, timeZone }: Readonly<{ userId: string; timeZone: string }>) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();

  const consents = useQuery(consentsQuery(userId));
  const consentsResult = consents.data;
  const imports = useQuery({
    ...importsQuery(userId),
    enabled: hydrated,
    refetchInterval: (query) => {
      const data = query.state.data;
      return Array.isArray(data) && data.some(isImportPending) ? IMPORT_POLL_MS : false;
    },
  });

  const signedOut = consentsResult === null || imports.data === null;
  const changed = consentsResult === 'account_changed' || imports.data === 'account_changed';
  useEffect(() => {
    if (changed) window.location.reload();
    else if (signedOut) window.location.assign('/sign-in?redirect=%2Fendurance%2Fupload');
  }, [changed, signedOut]);

  const items = Array.isArray(imports.data) ? imports.data : EMPTY_IMPORTS;
  // Invalidate the activities cache whenever a previously pending import in history (e.g. after a reload) finishes.
  const seenPending = useRef<Set<string>>(new Set());
  useEffect(() => {
    let completed = false;
    for (const item of items) {
      if (isImportPending(item)) {
        seenPending.current.add(item.id);
      } else if (seenPending.current.has(item.id)) {
        seenPending.current.delete(item.id);
        if (item.status === 'done') completed = true;
      }
    }
    if (completed) void queryClient.invalidateQueries({ queryKey: ['activities', userId] });
  }, [items, queryClient, userId]);

  const consentGate = resolveConsentGate({ data: consentsResult, isError: consents.isError });

  return (
    <>
      <PageHeader
        id="import-title"
        title={m.import_title()}
        actions={
          <Link to="/endurance" className={`${secondaryButton} min-h-11 gap-2`}>
            <Icon name="arrowBack" size={18} />
            {m.import_back()}
          </Link>
        }
      />
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 lg:gap-6">
        {consentGate === 'denied' && (
          <p role="status" className={`${box} flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4`}>
            {m.import_consent_notice()}
            <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
              {m.endurance_consent_link()}
            </Link>
          </p>
        )}
        {consentGate === 'error' && (
          <div role="alert" className={`${box} flex flex-wrap items-center justify-between gap-4 border-danger p-4`}>
            <p className="text-danger">{m.import_consent_error()}</p>
            <button
              type="button"
              onClick={() => void consents.refetch()}
              className="rounded-md border border-border px-4 py-2 font-semibold hover:bg-surface-muted"
            >
              {m.import_retry()}
            </button>
          </div>
        )}
        <UploadPanel userId={userId} timeZone={timeZone} consentGranted={consentGate === 'granted'} />
        <ImportHistory
          items={items}
          timeZone={timeZone}
          isPending={hydrated && imports.isPending}
          isError={imports.isError}
          onRetry={() => void imports.refetch()}
        />
      </div>
    </>
  );
}
