/** The message box's element id. There is one at a time: the open chat's. */
export const COMPOSER_INPUT_ID = "composer-input";

/** The message box on the page, and which chat it writes to. */
export interface ShownComposer {
  chatId: string | undefined;
  focus: () => void;
}

/**
 * How long a request waits for its chat's box. The new chat shows within a moment; a request that
 * outlived that (the chat never opened, you went elsewhere) would otherwise focus that chat's box
 * whenever you came back to it, much later.
 */
export const COMPOSER_FOCUS_WAIT_MS = 5_000;

/**
 * Hands the focus to a chat's message box once that chat is on screen. A dialog that opens a chat
 * (a new group) closes before the chat it moves to has rendered, or after: focusing whatever box
 * is on the page at that moment could give it to the chat being left, which then goes away and
 * takes the focus with it. The box asks as it appears, so the order doesn't matter, as long as it
 * appears within `COMPOSER_FOCUS_WAIT_MS`.
 */
export function createComposerFocus(now: () => number = Date.now) {
  let pending: { chatId: string; until: number } | null = null;
  return {
    /** Focus `chatId`'s box: now if `shown` is it, or once it appears. */
    request(chatId: string, shown: ShownComposer | null) {
      if (shown?.chatId === chatId) {
        pending = null;
        shown.focus();
      } else pending = { chatId, until: now() + COMPOSER_FOCUS_WAIT_MS };
    },
    /** `chatId`'s box appeared: whether it takes the focus. Only once per request, while it waits. */
    take(chatId: string) {
      const request = pending;
      if (request && now() > request.until) pending = null;
      if (pending?.chatId !== chatId) return false;
      pending = null;
      return true;
    },
  };
}

const composerFocus = createComposerFocus();

/** Focus `chatId`'s message box, now or as soon as that chat is on screen. */
export function focusComposer(chatId: string) {
  const element = document.getElementById(COMPOSER_INPUT_ID);
  composerFocus.request(
    chatId,
    element ? { chatId: element.dataset.chatId, focus: () => element.focus() } : null,
  );
}

/**
 * A message box appeared for `chatId`: whether it takes the focus someone asked for, unless the
 * focus has moved somewhere on purpose meanwhile.
 */
export function composerTakesFocus(chatId: string) {
  return (
    composerFocus.take(chatId) &&
    (document.activeElement === null || document.activeElement === document.body)
  );
}
