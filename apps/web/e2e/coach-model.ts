// A stand-in for the model provider behind the coach chat, shared by the suites of its cards: it answers each call with
// the next step of a script.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** The model's next answers: a tool call, or the closing text. */
export const script: ({ tool: string; input: object } | { text: string; wait?: Promise<void> })[] = [];
export const provider = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const step = script.shift() ?? { text: 'Done.' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type: string, data: object) => res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
    const response = { id: 'resp_e2e', created_at: 1, model: 'e2e-model' };
    emit('response.created', { response });
    const item =
      'text' in step
        ? { type: 'message', role: 'assistant', id: 'msg_e2e', content: [] }
        : { type: 'function_call', id: 'fc_e2e', call_id: `call_${script.length}`, name: step.tool, arguments: '' };
    emit('response.output_item.added', { output_index: 0, item });
    if ('text' in step) {
      emit('response.output_text.delta', { item_id: item.id, output_index: 0, delta: step.text });
    } else {
      item.arguments = JSON.stringify(step.input);
      emit('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: item.arguments });
    }
    const finish = () => {
      emit('response.output_item.done', { output_index: 0, item: { ...item, status: 'completed' } });
      emit('response.completed', { response: { ...response, usage: { input_tokens: 100, output_tokens: 50 } } });
      res.end();
    };
    if ('wait' in step && step.wait !== undefined) void step.wait.then(finish);
    else finish();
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
