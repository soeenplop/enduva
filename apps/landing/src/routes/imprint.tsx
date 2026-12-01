import { createFileRoute } from '@tanstack/react-router';
import { legalRoute } from '../components/LegalDocPage';
import { imprint } from '../legal/imprint';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/imprint')(legalRoute('/imprint/', () => m.page_imprint(), imprint));
