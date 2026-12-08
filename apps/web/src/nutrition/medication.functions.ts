import {
  createMedicationPeriod,
  deleteMedicationPeriod,
  listMedicationPeriods,
  type MedicationPeriod,
  type MedicationPeriodList,
  putMedicationPeriod,
} from '@enduva/api-client';
import { MedicationPeriodData } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callApi } from '../strength/api.server';

// Medication periods (#488) for the goal page. Special-category health data: adding and changing a period need the
// `health_data` consent (`consent_required`); listing and removing don't.

const UserInput = z.object({ userId: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), period: MedicationPeriodData });
const PutInput = z.object({ userId: z.uuid(), id: z.uuid(), period: MedicationPeriodData });
const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });

export const getMedications = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof UserInput>) => UserInput.parse(input))
  .handler(({ context, data: { userId } }) =>
    callApi(
      context.session,
      userId,
      'GET /v1/nutrition/medications',
      (o) => listMedicationPeriods(o),
      200,
      (res) => res.data as MedicationPeriodList,
    ),
  );

export const addMedication = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CreateInput>) => CreateInput.parse(input))
  .handler(({ context, data: { userId, period } }) =>
    callApi(
      context.session,
      userId,
      'POST /v1/nutrition/medications',
      (o) => createMedicationPeriod(period as Parameters<typeof createMedicationPeriod>[0], o),
      201,
      (res) => res.data as MedicationPeriod,
    ),
  );

export const saveMedication = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof PutInput>) => PutInput.parse(input))
  .handler(({ context, data: { userId, id, period } }) =>
    callApi(
      context.session,
      userId,
      'PUT /v1/nutrition/medications/{id}',
      (o) => putMedicationPeriod(id, period as Parameters<typeof putMedicationPeriod>[1], o),
      200,
      (res) => res.data as MedicationPeriod,
    ),
  );

export const removeMedication = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callApi(
      context.session,
      userId,
      'DELETE /v1/nutrition/medications/{id}',
      (o) => deleteMedicationPeriod(id, o),
      204,
      () => true as const,
    ),
  );
