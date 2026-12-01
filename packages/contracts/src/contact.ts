import * as z from 'zod';

/** Longest name the contact form accepts. */
export const CONTACT_NAME_MAX = 100;
/** Longest message the contact form accepts, in UTF-16 code units (the browser's `maxlength`). */
export const CONTACT_MESSAGE_MAX = 5000;

/**
 * Body of `POST /v1/contact`, the landing page's contact form (#281, the imprint's second contact channel). Sent to
 * the operator's inbox and never stored. `website` is a honeypot: people leave it empty, bots fill it in.
 */
export const ContactMessage = z
  .strictObject({
    name: z.string().trim().max(CONTACT_NAME_MAX).optional(),
    email: z.email().max(254),
    message: z.string().trim().min(1).max(CONTACT_MESSAGE_MAX),
    /** The Cloudflare Turnstile token of the form's widget; good for one request. */
    turnstileToken: z.string().min(1).max(2048),
    website: z.string().max(500).optional(),
  })
  .meta({ id: 'ContactMessage' });
export type ContactMessage = z.output<typeof ContactMessage>;
