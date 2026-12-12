import { Link } from '@tanstack/react-router';
import { box } from '../activities/ui';
import { m } from '../paraglide/messages.js';

/** The API answered `consent_required`: what is missing and where to give the consent. */
export function ConsentRequired({ text }: Readonly<{ text: string }>) {
  return (
    <div role="status" className={`${box} flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4`}>
      <p>{text}</p>
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </div>
  );
}
