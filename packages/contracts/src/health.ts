import * as z from 'zod';

/** Body of the health endpoints (`GET /v1/health`, `GET /v1/health/ready`). */
export const HealthStatus = z
  .object({
    status: z.literal('ok'),
    /**
     * Readiness only: whether the privacy event log is in use (ADR-0007 → Modes). `disabled`: deletions and consent
     * changes are not logged, so a restore can bring them back.
     */
    privacyLog: z.enum(['enabled', 'disabled']).optional(),
  })
  .meta({ id: 'HealthStatus' });

export type HealthStatus = z.output<typeof HealthStatus>;
