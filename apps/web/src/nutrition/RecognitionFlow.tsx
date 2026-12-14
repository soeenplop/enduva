import type { AiRecognition } from '@enduva/api-client';
import { AI_RECOGNITION_MAX_PHOTO_BYTES, AI_RECOGNITION_MAX_TEXT } from '@enduva/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { box } from '../activities/ui';
import { card, controlClass, Field, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import type { LabelScanError } from './label.functions';
import { PHOTO_TYPES } from './LabelScan';
import { stepOf } from './recognition';
import { answerRecognition, getRecognition, startRecognition, submitRecognition } from './recognition.functions';

// The AI recognition flow (task 3.8c), shared by the diary's recognition page and the ingredient editor of recipes and
// dishes (#649): the start form, the polling, the clarifying questions, and then the caller's review.

/** How long to wait between polls while the worker recognises the meal. */
const POLL_MS = 2_000;

export type StartError = LabelScanError | 'too_large' | 'upload_failed' | 'missing_input';

const errorText = (error: StartError): string => {
  switch (error) {
    case 'ai_consent_required':
      return m.recognition_ai_consent();
    case 'consent_required':
      return m.recognition_health_consent();
    case 'quota_exceeded':
      return m.label_scan_quota();
    case 'busy':
      return m.recognition_busy();
    case 'not_configured':
      return m.recognition_not_configured();
    case 'not_a_photo':
      return m.label_scan_not_a_photo();
    case 'too_large':
      return m.label_scan_too_large();
    case 'missing_input':
      return m.recognition_missing_input();
    case 'signed_out':
    case 'account_changed':
      return m.label_scan_signed_out();
    case 'upload_failed':
      return m.recognition_photo_failed();
    case 'unreadable':
    case 'unavailable':
      return m.recognition_failed();
  }
};

/** An error, with the link to the consents where one is missing. */
export function ErrorMessage({ error }: Readonly<{ error: StartError }>) {
  return (
    <p role="alert" className="text-danger">
      {errorText(error)}
      {(error === 'ai_consent_required' || error === 'consent_required') && (
        <>
          {' '}
          <Link to="/profile" hash="consent-title" className="font-semibold text-primary underline">
            {m.endurance_consent_link()}
          </Link>
        </>
      )}
    </p>
  );
}

export function StartForm({ userId, onStarted }: Readonly<{ userId: string; onStarted: (id: string) => void }>) {
  const hydrated = useHydrated();
  const [state, setState] = useState<'idle' | 'sending' | { error: StartError }>('idle');

  async function start(text: string, photo: File | undefined) {
    if (text === '' && photo === undefined) return setState({ error: 'missing_input' });
    if (photo !== undefined && !PHOTO_TYPES.includes(photo.type)) return setState({ error: 'not_a_photo' });
    if (photo !== undefined && photo.size > AI_RECOGNITION_MAX_PHOTO_BYTES) return setState({ error: 'too_large' });
    setState('sending');
    // The review groups dishes (#612), so ask for them.
    const request = { ...(text !== '' && { text }), photo: photo !== undefined, dishes: true };
    const started = await startRecognition({ data: { userId, request } });
    if (!started.ok) return setState({ error: started.error });
    const { recognition, upload } = started.data;
    if (photo !== undefined && upload !== undefined) {
      const put = await fetch(upload.url, {
        method: 'PUT',
        body: photo,
        headers: { 'content-type': photo.type },
        credentials: 'omit',
      }).catch(() => undefined);
      if (put === undefined || !put.ok) return setState({ error: put?.status === 413 ? 'too_large' : 'upload_failed' });
      const submitted = await submitRecognition({ data: { userId, id: recognition.id } });
      if (!submitted.ok) return setState({ error: submitted.error });
    }
    onStarted(recognition.id);
  }

  return (
    <section aria-labelledby="recognize-start" className={card}>
      <h2 id="recognize-start" className="sr-only">
        {m.recognition_title()}
      </h2>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const form = new FormData(event.currentTarget);
          const text = form.get('text');
          const photo = form.get('photo');
          void start(
            typeof text === 'string' ? text.trim() : '',
            photo instanceof File && photo.size > 0 ? photo : undefined,
          );
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="recognize-text" className="text-small font-semibold">
            {m.recognition_text_label()}
          </label>
          <textarea
            id="recognize-text"
            name="text"
            rows={3}
            maxLength={AI_RECOGNITION_MAX_TEXT}
            aria-describedby="recognize-text-hint"
            className={`${controlClass} h-auto py-2`}
          />
          <p id="recognize-text-hint" className="text-small text-muted">
            {m.recognition_text_hint()}
          </p>
        </div>
        <Field label={m.recognition_photo_label()} name="photo" type="file" accept={PHOTO_TYPES.join(',')} />
        <div aria-live="polite">
          {state === 'sending' && <p role="status">{m.recognition_sending()}</p>}
          {typeof state === 'object' && <ErrorMessage error={state.error} />}
        </div>
        <div>
          <button type="submit" className={primaryButton} disabled={!hydrated || state === 'sending'}>
            {m.recognition_submit()}
          </button>
        </div>
      </form>
    </section>
  );
}

/** One recognition by its id: working, failed, its questions, then `review` for the recognised items. */
export function Recognition({
  userId,
  id,
  onRestart,
  review,
}: Readonly<{
  userId: string;
  id: string;
  onRestart: () => void;
  review: (recognition: AiRecognition) => ReactNode;
}>) {
  const queryClient = useQueryClient();
  const queryKey = ['recognition', userId, id];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getRecognition({ data: { userId, id }, signal }),
    refetchInterval: (q) => (q.state.data?.ok === true && q.state.data.data.status === 'pending' ? POLL_MS : false),
    refetchOnWindowFocus: false,
  });
  const [skipped, setSkipped] = useState(false);
  const restart = (
    <button type="button" className={secondaryButton} onClick={onRestart}>
      {m.recognition_start_again()}
    </button>
  );
  if (query.data === undefined) {
    if (!query.isError) return <p className="text-muted">{m.foods_loading()}</p>;
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorMessage error="unavailable" />
        {restart}
      </div>
    );
  }
  if (!query.data.ok)
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorMessage error={query.data.error} />
        {restart}
      </div>
    );
  const recognition = query.data.data;
  switch (stepOf(recognition, skipped)) {
    case 'working':
      return (
        <p role="status" className={`${box} p-4`}>
          {m.recognition_working()}
        </p>
      );
    case 'failed':
      return (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-danger">
            {['upload_missing', 'photo_missing', 'invalid_photo'].includes(recognition.error ?? '')
              ? m.recognition_photo_failed()
              : recognition.error === 'consent_required'
                ? m.recognition_ai_consent()
                : m.recognition_failed()}
          </p>
          {restart}
        </div>
      );
    case 'questions':
      return (
        <Questions
          userId={userId}
          recognition={recognition}
          onAnswered={(next) => queryClient.setQueryData(queryKey, { ok: true, data: next })}
          onSkip={() => setSkipped(true)}
        />
      );
    case 'review':
      return review(recognition);
  }
}

function Questions({
  userId,
  recognition,
  onAnswered,
  onSkip,
}: Readonly<{
  userId: string;
  recognition: AiRecognition;
  onAnswered: (recognition: AiRecognition) => void;
  onSkip: () => void;
}>) {
  const hydrated = useHydrated();
  const [answers, setAnswers] = useState<Readonly<Record<string, string>>>({});
  const [state, setState] = useState<'idle' | 'sending' | { error: StartError }>('idle');
  async function submit() {
    const given = Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer }));
    setState('sending');
    const answered = await answerRecognition({ data: { userId, id: recognition.id, answers: given } });
    if (!answered.ok) return setState({ error: answered.error });
    onAnswered(answered.data);
  }
  return (
    <section aria-labelledby="recognize-questions" className={card}>
      <h2 id="recognize-questions" className="mb-1 text-lead font-bold">
        {m.recognition_questions_title()}
      </h2>
      <p className="mb-4 text-small text-muted">{m.recognition_questions_text()}</p>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void submit();
        }}
      >
        {recognition.questions.map((question) => (
          <fieldset key={question.id} className="flex flex-col gap-2">
            <legend className="mb-2 font-semibold">{question.text}</legend>
            {question.options.map((option) => (
              <label key={option} className="flex min-h-11 items-center gap-3">
                <input
                  type="radio"
                  name={`question-${question.id}`}
                  value={option}
                  checked={answers[question.id] === option}
                  onChange={() => setAnswers({ ...answers, [question.id]: option })}
                />
                {option}
              </label>
            ))}
          </fieldset>
        ))}
        <div aria-live="polite">{typeof state === 'object' && <ErrorMessage error={state.error} />}</div>
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            className={primaryButton}
            disabled={!hydrated || state === 'sending' || Object.keys(answers).length === 0}
          >
            {m.recognition_answer_submit()}
          </button>
          <button type="button" className={secondaryButton} disabled={state === 'sending'} onClick={onSkip}>
            {m.recognition_skip()}
          </button>
        </div>
      </form>
    </section>
  );
}
