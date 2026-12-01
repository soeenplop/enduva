import { describe, expect, it } from 'vitest';

import { CONTACT_MESSAGE_MAX, ContactMessage } from '../src/contact.js';

const valid = { email: 'erika@example.org', message: 'Hallo', turnstileToken: 'token' };

describe('ContactMessage', () => {
  it('accepts a message with or without a name and trims the text fields', () => {
    expect(ContactMessage.parse({ ...valid, name: '  Erika ', message: ' Hallo \n' })).toEqual({
      ...valid,
      name: 'Erika',
    });
    expect(ContactMessage.parse(valid)).toEqual(valid);
  });

  it('limits the message length and refuses unknown fields', () => {
    expect(ContactMessage.safeParse({ ...valid, message: 'x'.repeat(CONTACT_MESSAGE_MAX) }).success).toBe(true);
    expect(ContactMessage.safeParse({ ...valid, message: 'x'.repeat(CONTACT_MESSAGE_MAX + 1) }).success).toBe(false);
    expect(ContactMessage.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
});
