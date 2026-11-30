import { createFileRoute } from '@tanstack/react-router';
import { legalRoute } from '../components/LegalDocPage';
import { privacy } from '../legal/privacy';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/privacy')(legalRoute('/privacy/', () => m.page_privacy(), privacy));
