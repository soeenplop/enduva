import { useChat } from '@ai-sdk/react';
import type { CoachReply } from '@enduva/api-client';
import { CoachReply as ReplySchema } from '@enduva/contracts';
import { DefaultChatTransport } from 'ai';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { sendMessage, type CoachOutcome, type CoachError } from './coach.functions';

const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reset') }),
  z.object({ kind: z.literal('tool') }),
  z.object({ kind: z.literal('text'), delta: z.string() }),
  z.object({ kind: z.literal('committed'), reply: ReplySchema }),
  z.object({ kind: z.literal('failed'), code: z.string() }),
]);

function failure(code: string): CoachError {
  switch (code) {
    case 'ai_quota_exceeded':
      return 'quota_exceeded';
    case 'rate_limited':
      return 'busy';
    case 'ai_consent_required':
    case 'consent_required':
      return code;
    case 'ai_unavailable':
      return 'not_configured';
    default:
      return 'unavailable';
  }
}

class CoachRequestError extends Error {
  constructor(readonly code: CoachError) {
    super(code);
  }
}

export function useCoachStream(userId: string) {
  const [draft, setDraft] = useState('');
  const [working, setWorking] = useState(false);
  const result = useRef<CoachOutcome<CoachReply> | undefined>(undefined);
  const chat = useChat({
    id: userId,
    transport: new DefaultChatTransport({
      prepareSendMessagesRequest: ({ body }) => ({ body: body ?? {} }),
      fetch: async (_, init) => {
        const { text } = z.object({ text: z.string() }).parse(JSON.parse(z.string().parse(init?.body)));
        const response = await sendMessage({
          data: { userId, text },
          ...(init?.signal ? { signal: init.signal } : {}),
        });
        const error = response.headers.get('x-coach-error') as CoachError | null;
        if (error) throw new CoachRequestError(error);
        return response;
      },
    }),
    onError(error) {
      if (error instanceof CoachRequestError) result.current = { ok: false, error: error.code };
    },
    onData(part) {
      if (part.type !== 'data-coach') return;
      const event = eventSchema.parse(part.data);
      switch (event.kind) {
        case 'reset':
          setDraft('');
          break;
        case 'tool':
          setDraft('');
          setWorking(true);
          break;
        case 'text':
          setWorking(false);
          setDraft((old) => old + event.delta);
          break;
        case 'committed':
          result.current = { ok: true, data: event.reply as CoachReply };
          break;
        case 'failed':
          result.current = { ok: false, error: failure(event.code) };
          break;
      }
    },
  });
  async function send(text: string) {
    result.current = undefined;
    setWorking(false);
    setDraft('');
    chat.setMessages([]);
    await chat.sendMessage({ text }, { body: { text } }).catch(() => undefined);
    return result.current as CoachOutcome<CoachReply> | undefined;
  }
  return { draft, working, send };
}
