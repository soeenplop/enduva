import { useEffect, useState } from 'react';
import { card, primaryButton, secondaryButton, useHydrated } from '../components/form';
import { m } from '../paraglide/messages.js';
import { clearDishDraft, type DishDraft, loadDishDraft, storeDishDraft } from './dish-draft';

/**
 * Keeps a recipe or dish form's `current` state in this browser while it differs from `initial` (#663), and offers an
 * earlier draft for the same target once the page is hydrated. `clear` drops it after a save.
 */
export function useDishDraft(
  userId: string,
  current: DishDraft,
  initial: DishDraft,
  restore: (draft: DishDraft) => void,
) {
  const hydrated = useHydrated();
  const { target } = current;
  const currentJson = JSON.stringify(current);
  const initialJson = JSON.stringify(initial);
  // An earlier draft to offer: undefined until the browser was checked, null once there is none or it was decided.
  const [offer, setOffer] = useState<DishDraft | null>();
  if (hydrated && offer === undefined) {
    const saved = loadDishDraft(userId, target);
    setOffer(saved && JSON.stringify(saved) !== initialJson ? saved : null);
  }
  // Editing while the earlier draft is still offered replaces it: the banner goes and this form's state is kept.
  if (offer && currentJson !== initialJson) setOffer(null);

  useEffect(() => {
    // Until the user continues, discards or edits, an earlier draft stays as it was.
    if (offer !== null) return;
    if (currentJson !== initialJson) storeDishDraft(userId, JSON.parse(currentJson) as DishDraft);
    else clearDishDraft(userId, target);
  }, [offer, userId, target, currentJson, initialJson]);

  return {
    offer: offer ?? undefined,
    resume: (draft: DishDraft) => {
      restore(draft);
      setOffer(null);
    },
    discard: () => {
      clearDishDraft(userId, target);
      setOffer(null);
    },
    clear: () => clearDishDraft(userId, target),
  };
}

/** "You have an unsaved draft from earlier": continue or discard it. */
export function DraftOffer({
  draft,
  onResume,
  onDiscard,
}: Readonly<{ draft: DishDraft; onResume: (draft: DishDraft) => void; onDiscard: () => void }>) {
  return (
    <div role="status" className={`${card} flex flex-wrap items-center gap-3`}>
      <p className="min-w-0 flex-1">{m.draft_found()}</p>
      <button type="button" className={primaryButton} onClick={() => onResume(draft)}>
        {m.draft_continue()}
      </button>
      <button type="button" className={secondaryButton} onClick={onDiscard}>
        {m.draft_discard()}
      </button>
    </div>
  );
}
