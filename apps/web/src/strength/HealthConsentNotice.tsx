import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { box } from '../activities/ui';
import { consentsQuery } from '../consent/queries';
import { m } from '../paraglide/messages.js';

/**
 * Workouts are health data (Art. 9 GDPR). Without the consent no new ones are stored, but the existing ones can still
 * be read and deleted, so the history stays and says why nothing new arrives.
 */
export function HealthConsentNotice({ userId }: Readonly<{ userId: string }>) {
  const consents = useQuery(consentsQuery(userId)).data;
  const granted = Array.isArray(consents) ? consents.some((c) => c.purpose === 'health_data' && c.granted) : true;
  if (granted) return null;
  return (
    <p role="status" className={`${box} flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4`}>
      {m.workouts_consent()}
      <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
        {m.endurance_consent_link()}
      </Link>
    </p>
  );
}
