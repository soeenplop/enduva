// Recorded fixtures for AI calls (task 1.8): tests never call a provider. A recording holds the exact request a prompt
// renders and the model responses to replay. The replaying model fails a call whose request differs from the
// recording, so changing a prompt without a new version and recording shows up as a failing test.
import { readFileSync } from 'node:fs';

import { MockLanguageModelV4 } from 'ai/test';
import * as z from 'zod';

import type { ModelRegistry } from '../src/ai/models.js';
import { promptRef } from '../src/ai/prompts/prompt.js';

const AiRecording = z.object({
  /** `<id>@<version>` of the prompt it was recorded with. */
  prompt: z.string(),
  modelId: z.string(),
  request: z.object({ system: z.string(), prompt: z.string() }),
  responses: z.array(z.object({ text: z.string(), inputTokens: z.number(), outputTokens: z.number() })).min(1),
});
export type AiRecording = z.output<typeof AiRecording>;
type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];

/**
 * The recording `name`, made with `prompt`'s current version. A schema-only change may still accept the recorded
 * output, so the version (not only the rendered text) must match.
 */
export function loadRecording(name: string, prompt: Parameters<typeof promptRef>[0]): AiRecording {
  const recording = AiRecording.parse(
    JSON.parse(readFileSync(new URL(`fixtures/ai/${name}.json`, import.meta.url), 'utf8')),
  );
  if (recording.prompt !== promptRef(prompt))
    throw new Error(`Recording ${name} is of ${recording.prompt}, not ${promptRef(prompt)}`);
  return recording;
}

/** The request of a call, in the recording's shape. */
function requestOf(options: CallOptions): AiRecording['request'] {
  const system = options.prompt.flatMap((message) => (message.role === 'system' ? [message.content] : []));
  const user = options.prompt.flatMap((message) =>
    message.role === 'user' ? message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])) : [],
  );
  return { system: system.join('\n'), prompt: user.join('\n') };
}

/** A model that answers with the recording's responses, in order, and refuses any other request. */
export function replay(recording: AiRecording, beforeCall?: () => Promise<void>): MockLanguageModelV4 {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: recording.modelId,
    doGenerate: async (options) => {
      const request = requestOf(options);
      if (request.system !== recording.request.system || request.prompt !== recording.request.prompt)
        throw new Error(`Request differs from the recording of ${recording.prompt}`);
      const response = recording.responses[next++];
      if (response === undefined) throw new Error(`Recording of ${recording.prompt} has no more responses`);
      await beforeCall?.();
      return {
        content: [{ type: 'text', text: response.text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: response.inputTokens, noCache: response.inputTokens, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: response.outputTokens, text: response.outputTokens, reasoning: 0 },
        },
        response: { modelId: recording.modelId },
        warnings: [],
      };
    },
  });
}

/** A registry with `model` in every role. */
export const fixtureModels = (model: MockLanguageModelV4): ModelRegistry => ({
  fast: model,
  smart: model,
  vision: model,
});
