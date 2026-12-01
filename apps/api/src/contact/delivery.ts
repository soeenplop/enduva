import type { ContactMessage } from '@enduva/contracts';

import type { Env } from '../config/env.js';
import { ProblemException } from '../problem/problem.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RESEND_URL = 'https://api.resend.com/emails';
/** Neither call may hold the request for long. */
const TIMEOUT_MS = 10_000;
/** Turnstile widget action bound to the landing contact form, separating its tokens from sign-in. */
export const CONTACT_TURNSTILE_ACTION = 'contact';

export interface ContactConfig {
  readonly turnstileSecret: string;
  readonly resendApiKey: string;
  readonly to: string;
  readonly from: string;
  /** Lowercase hostnames derived from `CONTACT_ORIGINS`, verified against Turnstile's `hostname`. */
  readonly hostnames: readonly string[];
}

/** The contact form's delivery settings, or undefined if it isn't configured (the env schema allows both or none). */
export function contactConfig(env: Env): ContactConfig | undefined {
  const { TURNSTILE_SECRET: turnstileSecret, RESEND_API_KEY: resendApiKey } = env;
  if (turnstileSecret === undefined || resendApiKey === undefined) return undefined;
  const hostnames = [...new Set(env.CONTACT_ORIGINS.map((origin) => new URL(origin).hostname.toLowerCase()))];
  return { turnstileSecret, resendApiKey, to: env.CONTACT_TO, from: env.CONTACT_FROM, hostnames };
}

/**
 * Checks a Turnstile token with Cloudflare (siteverify) and binds it to the contact form's action and allowed landing
 * hostnames (so a token from the shared widget on `app.enduva.de` cannot be replayed here). `false` if Cloudflare
 * refused it or the context does not match; `contact_unavailable` if Cloudflare can't be reached.
 */
export async function verifyTurnstile(
  config: ContactConfig,
  token: string,
  remoteIp: string | undefined,
): Promise<boolean> {
  const form = new URLSearchParams({ secret: config.turnstileSecret, response: token });
  if (remoteIp !== undefined) form.set('remoteip', remoteIp);
  let response: Response;
  try {
    response = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ProblemException('contact_unavailable');
  }
  if (!response.ok) throw new ProblemException('contact_unavailable');
  const result = (await response.json().catch(() => ({}))) as {
    success?: unknown;
    action?: unknown;
    hostname?: unknown;
  };
  if (result.success !== true) return false;
  if (result.action !== CONTACT_TURNSTILE_ACTION) return false;
  return typeof result.hostname === 'string' && config.hostnames.includes(result.hostname.toLowerCase());
}

/** Control characters (line breaks included) would end a header; a subject is one line. */
const oneLine = (text: string) => text.replace(/\p{Cc}+/gu, ' ').trim();

/** The mail to the operator: plain text, `Reply-To` the sender, so answering goes straight to them. */
export function contactMail(config: ContactConfig, message: ContactMessage) {
  const name = message.name === undefined || message.name === '' ? undefined : oneLine(message.name);
  return {
    from: config.from,
    to: [config.to],
    reply_to: message.email,
    subject: `Kontaktformular enduva.de: ${name ?? message.email}`,
    text: [`Name: ${name ?? '–'}`, `E-Mail: ${message.email}`, '', message.message, ''].join('\n'),
  };
}

/**
 * Hands the message to Resend. Any failure is `contact_unavailable`; the error never carries the message, so nothing
 * of it reaches the logs.
 */
export async function sendContactMail(config: ContactConfig, message: ContactMessage): Promise<void> {
  let response: Response;
  try {
    response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.resendApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(contactMail(config, message)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ProblemException('contact_unavailable');
  }
  if (!response.ok) throw new ProblemException('contact_unavailable');
}
