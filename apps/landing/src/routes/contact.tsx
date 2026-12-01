import { createFileRoute, Link } from '@tanstack/react-router';
import { type FormEvent, useState, useSyncExternalStore } from 'react';
import { contactEndpoint, turnstileSiteKey } from '../../site.mjs';
import { LegalLayout } from '../components/LegalLayout';
import { Turnstile } from '../components/Turnstile';
import { m } from '../paraglide/messages.js';
import { pageHead } from '../seo';

export const Route = createFileRoute('/contact')({
  head: () =>
    pageHead({
      path: '/contact/',
      title: `${m.page_contact()} | Enduva`,
      description: m.contact_description(),
    }),
  component: ContactPage,
});

const CONTACT_EMAIL = 'hello@binda.one';
/** Kept in sync with `CONTACT_NAME_MAX` / `CONTACT_MESSAGE_MAX` in `@enduva/contracts`. */
const NAME_MAX = 100;
const EMAIL_MAX = 254;
const MESSAGE_MAX = 5000;

type ContactError = 'captcha' | 'captcha_missing' | 'invalid' | 'rate_limited' | 'unavailable';
type ContactStatus = { kind: 'sent' } | { kind: 'error'; error: ContactError };

const noSubscription = () => () => {};

/** False in the static prerender and until hydration, so a native submit never fires before JS attaches. */
const useHydrated = () =>
  useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );

function errorText(error: ContactError): string {
  switch (error) {
    case 'captcha':
      return m.contact_error_captcha();
    case 'captcha_missing':
      return m.contact_error_captcha_missing();
    case 'invalid':
      return m.contact_error_invalid();
    case 'rate_limited':
      return m.contact_error_rate_limited();
    case 'unavailable':
      return m.contact_error_unavailable();
  }
}

function errorFromResponse(status: number, code: unknown): ContactError {
  if (code === 'captcha_failed') return 'captcha';
  if (code === 'bad_request') return 'invalid';
  if (code === 'rate_limited' || status === 429) return 'rate_limited';
  return 'unavailable';
}

function ContactPage() {
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<ContactStatus | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (
      !event.currentTarget.checkValidity() ||
      trimmedEmail === '' ||
      trimmedMessage === '' ||
      trimmedName.length > NAME_MAX ||
      trimmedMessage.length > MESSAGE_MAX
    ) {
      setStatus({ kind: 'error', error: 'invalid' });
      return;
    }

    if (token === null || token === '') {
      setStatus({ kind: 'error', error: 'captcha_missing' });
      return;
    }

    setSending(true);
    setStatus(null);
    const payload: Record<string, string> = {
      email: trimmedEmail,
      message: trimmedMessage,
      turnstileToken: token,
    };
    if (trimmedName !== '') payload.name = trimmedName;
    if (website !== '') payload.website = website;

    try {
      const response = await fetch(contactEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.ok) {
        setName('');
        setEmail('');
        setMessage('');
        setWebsite('');
        setStatus({ kind: 'sent' });
      } else {
        const body = (await response.json().catch(() => ({}))) as { code?: unknown };
        setStatus({ kind: 'error', error: errorFromResponse(response.status, body.code) });
      }
    } catch {
      setStatus({ kind: 'error', error: 'unavailable' });
    } finally {
      setSending(false);
      setToken(null);
      setResetKey((n) => n + 1);
    }
  }

  return (
    <LegalLayout path="/contact/" title={m.page_contact()} lead={m.contact_lead()}>
      <div className="contact-layout">
        <section className="card contact-card" aria-labelledby="contact-form-title">
          <h2 id="contact-form-title">{m.contact_form_title()}</h2>

          <noscript>
            <div className="notice" role="note">
              <p>
                {m.contact_noscript()} <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
              </p>
            </div>
          </noscript>

          <form className="contact-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="field">
              <label htmlFor="contact-name">{m.contact_name_label()}</label>
              <input
                id="contact-name"
                name="name"
                type="text"
                autoComplete="name"
                maxLength={NAME_MAX}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="contact-email">{m.contact_email_label()}</label>
              <input
                id="contact-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={EMAIL_MAX}
                aria-describedby="contact-email-hint"
                value={email}
                onChange={(event) => setEmail(event.currentTarget.value)}
              />
              <p id="contact-email-hint" className="field-hint">
                {m.contact_email_hint()}
              </p>
            </div>

            <div className="field">
              <label htmlFor="contact-message">{m.contact_message_label()}</label>
              <textarea
                id="contact-message"
                name="message"
                required
                rows={6}
                maxLength={MESSAGE_MAX}
                aria-describedby="contact-message-hint"
                value={message}
                onChange={(event) => setMessage(event.currentTarget.value)}
              />
              <p id="contact-message-hint" className="field-hint">
                {m.contact_message_hint({ max: String(MESSAGE_MAX) })}
              </p>
            </div>

            <div className="contact-hp" aria-hidden="true">
              <label htmlFor="contact-website">{m.contact_honeypot_label()}</label>
              <input
                id="contact-website"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(event) => setWebsite(event.currentTarget.value)}
              />
            </div>

            <Turnstile siteKey={turnstileSiteKey} resetKey={resetKey} onToken={setToken} />

            <div className="contact-actions">
              <button type="submit" className="button button-primary" disabled={!hydrated || sending}>
                {sending ? m.contact_sending() : m.contact_submit()}
              </button>
            </div>

            <div className="contact-feedback" aria-live="polite" aria-atomic="true">
              {status?.kind === 'sent' ? (
                <p role="status" className="contact-status contact-status-ok">
                  {m.contact_sent()}
                </p>
              ) : null}
              {status?.kind === 'error' ? (
                <p role="alert" className="contact-status contact-status-error">
                  {errorText(status.error)}
                  {status.error === 'unavailable' ? (
                    <>
                      {' '}
                      <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
          </form>

          <div className="contact-privacy">
            <h3>{m.contact_privacy_title()}</h3>
            <p>{m.contact_privacy_body()}</p>
            <p>
              <Link to="/privacy/">{m.contact_privacy_link()}</Link>
            </p>
          </div>
        </section>

        <aside className="card contact-aside" aria-labelledby="contact-email-title">
          <h2 id="contact-email-title">{m.contact_email_title()}</h2>
          <p>{m.contact_email_body()}</p>
          <p className="contact-email-link">
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
        </aside>
      </div>
    </LegalLayout>
  );
}
