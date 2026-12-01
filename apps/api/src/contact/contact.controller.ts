import { Body, Controller, Header, HttpCode, Inject, Ip, Post, Req } from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { ContactMessage } from '@enduva/contracts';
import type { Request } from 'express';

import { Public } from '../auth/auth.guard.js';
import { ProblemException } from '../problem/problem.js';
import { type ContactConfig, sendContactMail, verifyTurnstile } from './delivery.js';

export const CONTACT_CONFIG = Symbol('enduva.contact-config');

/** Messages per client IP and window; tighter than the global limit, the form is for people. */
export const CONTACT_LIMIT = 5;
export const CONTACT_WINDOW_SECONDS = 600;

/**
 * The landing page's contact form (#281): the imprint's second fast contact channel (§ 5 DDG). The message is
 * mailed to the operator via Resend and not stored by Enduva; it never reaches the logs (only route and status do).
 */
@Controller('contact')
export class ContactController {
  constructor(@Inject(CONTACT_CONFIG) private readonly config: ContactConfig | undefined) {}

  @Public()
  @Post()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { limit: CONTACT_LIMIT, ttl: seconds(CONTACT_WINDOW_SECONDS) } })
  async send(@Req() request: Request, @Body() body: unknown, @Ip() ip: string | undefined): Promise<void> {
    if (!request.is('application/json')) throw new ProblemException('unsupported_media_type');
    const parsed = ContactMessage.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    // A bot filled in the hidden field: answer like a delivery, so it learns nothing, and drop the message.
    if (parsed.data.website !== undefined && parsed.data.website !== '') return;
    const { config } = this;
    if (config === undefined) throw new ProblemException('contact_unavailable');
    if (!(await verifyTurnstile(config, parsed.data.turnstileToken, ip))) throw new ProblemException('captcha_failed');
    await sendContactMail(config, parsed.data);
  }
}
