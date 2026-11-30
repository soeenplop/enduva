import { createFileRoute } from '@tanstack/react-router';
import { legalRoute } from '../components/LegalDocPage';
import { disclaimer } from '../legal/disclaimer';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/disclaimer')(legalRoute('/disclaimer/', () => m.page_disclaimer(), disclaimer));
