// A stand-in for the model provider behind the coach chat, shared by the suites of its cards: it answers each call with
// the next step of a script.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The model's next answers: a tool call, or the closing text. */
export const script: ({ tool: string; input: object } | { text: string })[] = [];
export const provider = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const step = script.shift() ?? { text: 'Done.' };
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: 'resp_e2e',
        created_at: 0,
        model: 'e2e-model',
        output: [
          'text' in step
            ? {
                type: 'message',
                role: 'assistant',
                id: 'msg_e2e',
                content: [{ type: 'output_text', text: step.text, annotations: [] }],
              }
            : {
                type: 'function_call',
                id: 'fc_e2e',
                call_id: `call_${script.length}`,
                name: step.tool,
                arguments: JSON.stringify(step.input),
              },
        ],
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    );
  });
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');

/** The API's settings to use it. */
export const providerEnv = {
  OPENAI_API_KEY: 'e2e',
  OPENAI_BASE_URL: `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`,
  AI_MODEL_FAST: 'e2e-model',
  AI_MODEL_SMART: 'e2e-model',
  AI_MODEL_VISION: 'e2e-model',
};
