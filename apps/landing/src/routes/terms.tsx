import { createFileRoute } from '@tanstack/react-router';
import { legalRoute } from '../components/LegalDocPage';
import { terms } from '../legal/terms';
import { m } from '../paraglide/messages.js';

export const Route = createFileRoute('/terms')(legalRoute('/terms/', () => m.page_terms(), terms));
