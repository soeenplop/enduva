import { getMe } from '@enduva/api-client';
import { getRequest, setCookie } from '@tanstack/react-start/server';
import { api } from '../api/client.server';
import { webOrigin } from '../config.server';
import { cookieMaxAge, cookieName, isLocale } from '../paraglide/runtime.js';

/**
 * After a sign-in, the profile's language becomes this browser's locale cookie, so a new device starts in the
 * language the profile stores (#143); the page the sign-in lands on is rendered in it. Same cookie as the language
 * switch writes. Not before onboarding is done: the API creates the profile with the column default (`de`), and
 * onboarding is what stores the user's language. Best effort: without an answer, the browser keeps its language.
 */
export async function applyProfileLocale(accessToken: string): Promise<void> {
  try {
    const res = await getMe({}, api(accessToken));
    if (res.status !== 200 || res.data.onboardingCompletedAt === null || !isLocale(res.data.locale)) return;
    const secure = new URL(webOrigin(getRequest().url)).protocol === 'https:';
    setCookie(cookieName, res.data.locale, { path: '/', maxAge: cookieMaxAge, sameSite: 'lax', secure });
  } catch (error) {
    console.error('Applying the profile locale failed', error);
  }
}
