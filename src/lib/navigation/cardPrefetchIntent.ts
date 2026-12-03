type CardIntentState = {
  at: number;
  count: number;
  onKeyDown: (event: KeyboardEvent) => void;
};

const cardIntentStates = new WeakMap<Document, CardIntentState>();

export const listenForCardIntent = (
  card: HTMLElement | null,
  prefetch: () => void,
  isActivated = false,
) => {
  if (!card) return;
  const doc = card.ownerDocument;
  let current = cardIntentStates.get(doc);
  if (!current) {
    const created: CardIntentState = {
      at: 0,
      count: 0,
      onKeyDown: (event: KeyboardEvent) => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey) created.at = Date.now();
      },
    };
    cardIntentStates.set(doc, created);
    doc.addEventListener("keydown", created.onKeyDown, true);
    current = created;
  }
  const state = current;
  state.count += 1;
  if (isActivated && Date.now() - state.at < 1000) prefetch();
  card.addEventListener("pointerdown", prefetch, { passive: true });
  return () => {
    card.removeEventListener("pointerdown", prefetch);
    state.count -= 1;
    if (state.count <= 0) {
      doc.removeEventListener("keydown", state.onKeyDown, true);
      cardIntentStates.delete(doc);
    }
  };
};
