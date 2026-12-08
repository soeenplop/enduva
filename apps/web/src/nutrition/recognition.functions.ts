import {
  type AiRecognition,
  type AiRecognitionUpload,
  answerAiRecognition,
  createAiRecognition,
  getAiRecognition,
  submitAiRecognition,
} from '@enduva/api-client';
import { AiRecognitionAnswer, AiRecognitionCreate } from '@enduva/contracts';
import { createServerFn } from '@tanstack/react-start';
import * as z from 'zod';
import { sessionMiddleware } from '../auth/middleware';
import { callAi } from './ai.server';

// AI meal recognition (task 3.8c) over the API of 3.8a: create (with a signed upload URL for a photo), submit the
// uploaded photo, poll while the worker runs, answer the questions. The browser uploads the photo itself. Nothing here
// writes the diary; the page does that once the user confirms.

const IdInput = z.object({ userId: z.uuid(), id: z.uuid() });
const CreateInput = z.object({ userId: z.uuid(), request: AiRecognitionCreate });
const AnswersInput = IdInput.extend({ answers: z.array(AiRecognitionAnswer).min(1).max(10) });

export const startRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof CreateInput>) => CreateInput.parse(input))
  .handler(({ context, data: { userId, request } }) =>
    callAi<AiRecognitionUpload>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions',
      (options) =>
        createAiRecognition(
          { photo: request.photo, ...(request.text !== undefined && { text: request.text }) },
          options,
        ),
      201,
    ),
  );

export const submitRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions/{id}/submit',
      (options) => submitAiRecognition(id, options),
      202,
    ),
  );

export const getRecognition = createServerFn({ method: 'GET' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof IdInput>) => IdInput.parse(input))
  .handler(({ context, data: { userId, id } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'GET /v1/ai/nutrition/recognitions/{id}',
      (options) => getAiRecognition(id, options),
      200,
    ),
  );

export const answerRecognition = createServerFn({ method: 'POST' })
  .middleware([sessionMiddleware])
  .validator((input: z.input<typeof AnswersInput>) => AnswersInput.parse(input))
  .handler(({ context, data: { userId, id, answers } }) =>
    callAi<AiRecognition>(
      context.session,
      userId,
      'POST /v1/ai/nutrition/recognitions/{id}/answers',
      (options) => answerAiRecognition(id, { answers }, options),
      202,
    ),
  );
