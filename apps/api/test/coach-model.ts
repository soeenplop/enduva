// A scripted model for the coach chat's suites: each step answers with text, fails, or calls one or more tools.
import { MockLanguageModelV4 } from 'ai/test';

type CallOptions = Parameters<MockLanguageModelV4['doGenerate']>[0];
type ToolStep = { tool: string; input: (previous: unknown) => object };
export type CoachStep = ToolStep | { tools: ToolStep[] } | { text: string } | { fail: true };

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};

/** The tool results in the prompt, oldest first. */
const resultsOf = (options: CallOptions) =>
  options.prompt.flatMap((m) =>
    m.role === 'tool' ? m.content.flatMap((p) => (p.type === 'tool-result' ? [p.output] : [])) : [],
  );

/** `script`: the model's next answers, in order. `seen`: the tools, tool results and whole prompt of each call. */
export function scriptedCoachModel() {
  const seen: { tools: string[]; results: unknown[]; prompt: string }[] = [];
  const coach: { script: CoachStep[]; seen: typeof seen; model: MockLanguageModelV4 } = {
    script: [],
    seen,
    model: new MockLanguageModelV4({
      modelId: 'fixture-model',
      doGenerate: async (options) => {
        const results = resultsOf(options);
        seen.push({
          tools: (options.tools ?? []).map((t) => t.name),
          results,
          prompt: JSON.stringify(options.prompt),
        });
        const step = coach.script.shift();
        if (step === undefined) throw new Error('The script has no more steps');
        if ('fail' in step) throw new Error('Fixture provider failure');
        const answer = { usage, response: { modelId: 'fixture-model' }, warnings: [] };
        if ('text' in step)
          return {
            ...answer,
            content: [{ type: 'text', text: step.text }],
            finishReason: { unified: 'stop', raw: 'stop' },
          };
        const previous = (results.at(-1) as { value: unknown } | undefined)?.value;
        return {
          ...answer,
          content: ('tools' in step ? step.tools : [step]).map((call, i) => ({
            type: 'tool-call' as const,
            toolCallId: `call-${seen.length}-${i}`,
            toolName: call.tool,
            input: JSON.stringify(call.input(previous)),
          })),
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        };
      },
    }),
  };
  return coach;
}
