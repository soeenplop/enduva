import { pgSchema } from 'drizzle-orm/pg-core';

/** All user data: every table here has forced row-level security (ADR-0002). */
export const app = pgSchema('app');

/** The food catalog (BLS, Open Food Facts): shared reference data, no user's rows (ADR-0010). */
export const catalog = pgSchema('catalog');

/** The append-only privacy event log (ADR-0007, ADR-0010). */
export const privacyLog = pgSchema('privacy_log');
