import { type ErrorComponentProps, Link, useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { reportError } from '../error-tracking/client';
import { pageTitle } from './form';
import { m } from '../paraglide/messages.js';

/**
 * Shown for any error a route throws. Never renders the error itself, which may hold internals. The browser reports
 * it (scrubbed) to error tracking; effects don't run during SSR, so it is reported once.
 */
export function ErrorPage({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  useEffect(() => reportError(error), [error]);
  const retry = () => {
    reset();
    void router.invalidate();
  };
  return (
    <section role="alert" aria-labelledby="error-title" className="max-w-prose">
      <h1 id="error-title" className={`mb-4 ${pageTitle}`}>
        {m.error_title()}
      </h1>
      <p className="mb-6 text-muted">{m.error_body()}</p>
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" onClick={retry} className="rounded-md bg-primary px-4 py-2 font-semibold text-on-primary">
          {m.error_retry()}
        </button>
        <Link to="/" className="font-semibold text-primary underline">
          {m.back_home()}
        </Link>
      </div>
    </section>
  );
}
