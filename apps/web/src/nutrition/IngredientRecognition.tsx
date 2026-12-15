import type { AiRecognition, DishIngredient } from '@enduva/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { card, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { Icon } from '../components/icons';
import { m } from '../paraglide/messages.js';
import { kcal } from './DiaryUi';
import { choiceKcal, ingredientFor, initialDrafts, type ItemDraft, parseAmount } from './recognition';
import { Recognition, StartForm } from './RecognitionFlow';
import { ItemRow, recognisedFood } from './RecognitionReview';

// AI recognition for the ingredients of a recipe or dish (#649): the diary's flow (start form, questions, review of
// the items) in a dialog, whose kept items become ingredients with their amounts instead of diary entries. The API
// asks for the same consents (health data and AI nutrition) as in the diary.

/** "Recognise with AI" and its dialog; `onAdd` gets the reviewed items as ingredients, at most `room` of them. */
export function IngredientRecognition({
  userId,
  room,
  onAdd,
}: Readonly<{ userId: string; room: number; onAdd: (ingredients: DishIngredient[]) => void }>) {
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`${secondaryButton} min-h-11 gap-2 self-start`}
        disabled={!hydrated}
        onClick={() => setOpen(true)}
      >
        <Icon name="uploadFile" size={18} />
        {m.recognition_entry()}
      </button>
      {open && (
        <RecognitionDialog
          userId={userId}
          room={room}
          onClose={() => setOpen(false)}
          onAdd={(ingredients) => {
            onAdd(ingredients);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/**
 * A modal `<dialog>` in the body: outside the recipe or dish form in the page, so its own forms don't nest (their
 * submit events stop before the recipe form in React's tree, see RecognitionFlow).
 */
function RecognitionDialog({
  userId,
  room,
  onClose,
  onAdd,
}: Readonly<{ userId: string; room: number; onClose: () => void; onAdd: (ingredients: DishIngredient[]) => void }>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState<string>();
  // Set the moment the dialog starts closing (its close button, Escape), before the native close event and React's
  // unmount: a confirmation still looking up its foods then adds nothing.
  const closed = useRef(false);
  const shut = () => {
    closed.current = true;
  };
  const add = (ingredients: DishIngredient[]) => {
    if (!closed.current) onAdd(ingredients);
  };
  useEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="ingredient-recognition-title"
      className="m-auto w-[calc(100%-2rem)] max-w-3xl rounded-lg bg-background p-0 text-text backdrop:bg-black/40"
      onCancel={shut}
      onClose={() => {
        shut();
        onClose();
      }}
    >
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="ingredient-recognition-title" className="text-lead font-bold">
              {m.recognition_title()}
            </h2>
            <p className="text-small text-muted">{m.recipe_ingredient_recognise_text()}</p>
          </div>
          <button
            type="button"
            className={`${secondaryButton} size-11 shrink-0 p-0`}
            aria-label={m.recipe_ingredient_recognise_close()}
            onClick={() => {
              shut();
              dialog.current?.close();
            }}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
        {id === undefined ? (
          <StartForm userId={userId} onStarted={setId} />
        ) : (
          <Recognition
            key={id}
            userId={userId}
            id={id}
            onRestart={() => setId(undefined)}
            review={(recognition) => (
              <IngredientReview
                key={`${recognition.id}:${String(recognition.refined)}`}
                userId={userId}
                recognition={recognition}
                room={room}
                closed={() => closed.current}
                onAdd={add}
              />
            )}
          />
        )}
      </div>
    </dialog>,
    document.body,
  );
}

/**
 * The recognised items to keep as ingredients: the diary's item rows, without its meal and dish shares. A recognised
 * dish's items are its ingredients at the whole dish's amounts, so they are listed like the others.
 */
function IngredientReview({
  userId,
  recognition,
  room,
  closed,
  onAdd,
}: Readonly<{
  userId: string;
  recognition: AiRecognition;
  room: number;
  /** Whether the dialog started closing: a confirmation stops looking up its foods then. */
  closed: () => boolean;
  onAdd: (ingredients: DishIngredient[]) => void;
}>) {
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<ItemDraft[]>(() => initialDrafts(recognition.items));
  const [state, setState] = useState<'idle' | 'pending' | { error: string }>('idle');
  const rows = recognition.items.flatMap((item) => {
    const draft = drafts.find((d) => d.id === item.id);
    return draft === undefined ? [] : [{ item, draft }];
  });
  const kept = rows.filter(({ draft }) => draft.kept);
  const total = kept.reduce((sum, { item, draft }) => {
    const amount = parseAmount(draft.amount);
    return sum + (amount === undefined ? 0 : (choiceKcal(item, draft.choice, amount) ?? 0));
  }, 0);

  async function confirm() {
    if (kept.length === 0) return setState({ error: m.recognition_nothing() });
    if (kept.length > room) return setState({ error: m.recipe_ingredient_too_many({ room }) });
    if (kept.some(({ draft }) => parseAmount(draft.amount) === undefined))
      return setState({ error: m.recognition_invalid_amount() });
    setState('pending');
    const ingredients: DishIngredient[] = [];
    for (const { item, draft } of kept) {
      const food = await recognisedFood(queryClient, userId, item, draft.choice).catch(() => undefined);
      if (closed()) return;
      if (food === undefined) return setState({ error: m.recognition_food_error() });
      ingredients.push(ingredientFor(recognition, item, parseAmount(draft.amount)!, food));
    }
    onAdd(ingredients);
  }

  return (
    <section aria-labelledby="ingredient-review" className="flex flex-col gap-4">
      <div>
        <h3 id="ingredient-review" className="text-lead font-bold">
          {m.recognition_review_title()}
        </h3>
        <p className="text-small text-muted">{m.recipe_ingredient_review_text()}</p>
      </div>
      <ul className="flex flex-col gap-3">
        {rows.map(({ item, draft }) => (
          <ItemRow
            key={item.id}
            item={item}
            draft={draft}
            saved={false}
            onChange={(change) =>
              setDrafts((current) => current.map((d) => (d.id === item.id ? { ...d, ...change } : d)))
            }
          />
        ))}
      </ul>
      <div className={`${card} flex flex-col gap-4`}>
        <p className="font-semibold">{m.recognition_total({ kcal: kcal(Math.round(total)) })}</p>
        <div aria-live="polite">
          {typeof state === 'object' && (
            <p role="alert" className="text-danger">
              {state.error}
            </p>
          )}
        </div>
        <div>
          <button
            type="button"
            className={primaryButton}
            disabled={!hydrated || state === 'pending'}
            onClick={() => void confirm()}
          >
            {m.recipe_ingredient_recognise_confirm()}
          </button>
        </div>
      </div>
    </section>
  );
}
