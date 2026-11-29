import { createServerFn } from '@tanstack/react-start';

import { glitchtipDsn } from '../config.server';

/** The browser SDK's settings: the DSN of the GlitchTip `web` project (public), or null when tracking is off. */
export const getErrorTrackingConfig = createServerFn({ method: 'GET' }).handler(() => ({
  dsn: glitchtipDsn() ?? null,
}));
