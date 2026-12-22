import { createFileRoute } from '@tanstack/react-router';
import { HelpPage } from '../components/HelpPage';
import { help } from '../help/content';
import { m } from '../paraglide/messages.js';
import { getLocale } from '../paraglide/runtime.js';
import { pageHead } from '../seo';

export const Route = createFileRoute('/help')({
  head: () =>
    pageHead({ path: '/help/', title: `${m.page_help()} | Enduva`, description: help[getLocale()].description }),
  component: HelpPage,
});
