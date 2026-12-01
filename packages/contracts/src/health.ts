import * as z from 'zod';

/** Body of the health endpoints (`GET /v1/health`, `GET /v1/health/ready`). */
export const HealthStatus = z
  .object({
    status: z.literal('ok'),
    /**
     * Readiness only: the privacy event log (ADR-0007 → Modes). `enabled`: in use and usable (an enabled log that
     * isn't usable makes readiness answer `503 privacy_log_unavailable`). `disabled`: deletions and consent changes are
     * not logged, so a restore can bring them back. `unconfigured`: enabled without a log outside production; privacy
     * writes are refused.
     */
    privacyLog: z.enum(['enabled', 'disabled', 'unconfigured']).optional(),
  })
  .meta({ id: 'HealthStatus' });

export type HealthStatus = z.output<typeof HealthStatus>;
