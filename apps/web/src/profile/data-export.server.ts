import { readClaims } from '../auth/claims';
import { dropSession, getSession } from '../auth/session.server';
import { apiBaseUrl } from '../config.server';

const redirect = (location: string) => new Response(null, { status: 303, headers: { location } });

/**
 * `GET /data-export?account=<user id>`: streams the user's ready export from the API (`GET /v1/me/export/download`)
 * with this browser's session, so the token never reaches the page. `account` is the account the profile page showed
 * the export for: if this browser has signed in as someone else since (a stale tab), nothing is downloaded and the
 * browser goes back to the profile, which then shows the current account. Signed out → sign-in; nothing ready
 * (expired meanwhile) → back to the profile, which shows the status.
 */
export async function downloadExport(request: Request): Promise<Response> {
  const session = await getSession();
  if (session === null) return redirect('/sign-in?redirect=%2Fprofile');
  const account = new URL(request.url).searchParams.get('account');
  if (account === null || readClaims(session.accessToken)?.sub !== account) return redirect('/profile');
  const res = await fetch(new URL('v1/me/export/download', apiBaseUrl()), {
    headers: { authorization: `Bearer ${session.accessToken}` },
    cache: 'no-store',
  });
  if (res.status === 200 && res.body !== null)
    return new Response(res.body, {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': res.headers.get('content-disposition') ?? 'attachment; filename="enduva-export.zip"',
        'cache-control': 'no-store',
      },
    });
  await res.body?.cancel();
  if (res.status === 401) {
    await dropSession();
    return redirect('/sign-in?redirect=%2Fprofile');
  }
  if (res.status === 404) return redirect('/profile');
  console.error('GET /v1/me/export/download failed', res.status);
  return new Response('Download unavailable', { status: 502, headers: { 'cache-control': 'no-store' } });
}
