export type TicketStart = "bottom" | "firstUnread" | "top";

declare global {
  interface Window {
    __ticketStart?: { path: string; held: boolean; standIn?: boolean; comment?: string; stop: () => void };
  }
}

export const FIRST_PAINT_THREAD_LIMIT = 40;

export function holdTicketStart() {
  const path = window.location.pathname;
  const link = new URLSearchParams(window.location.search).get("commentId") ?? window.location.hash;
  const linkedComment = /^#?comment-(\d+)$/.exec(link)?.[1];
  if ((link && !linkedComment) || window.__ticketStart?.path === path) return;
  window.__ticketStart?.stop();
  window.history.scrollRestoration = "manual";

  const gestures = ["wheel", "touchstart", "pointerdown", "keydown"];
  const visible = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector)).find((element) => element.getClientRects().length > 0);
  const visibleThread = () => visible("[data-ticket-start]");
  const reserveTitleHeight = () => {
    const title = visible("[data-title-container]");
    if (title) document.documentElement.style.setProperty("--ticket-title-h", `${title.offsetHeight}px`);
  };
  const startOffset = (thread: HTMLElement) => {
    const extraRoom = Number(thread.closest<HTMLElement>("[data-ticket-extra-room]")?.dataset.ticketExtraRoom ?? 0);
    const end = document.documentElement.scrollHeight - extraRoom - window.innerHeight;
    if (linkedComment) {
      const row = thread.querySelector(`[data-ticket-comment="${linkedComment}"]`);
      if (!row) return null;
      start.comment = linkedComment;
      const box = row.getBoundingClientRect();
      return Math.min(end, box.top + window.scrollY - (window.innerHeight - box.height) / 2);
    }
    if (thread.dataset.ticketStart === "firstUnread") {
      const row = thread.querySelector("[data-ticket-first-unread]");
      return row ? Math.min(end, row.getBoundingClientRect().top + window.scrollY - Math.round(window.innerHeight / 3)) : null;
    }
    const composer = thread.querySelector("#comment");
    if (!composer) return end;
    const box = composer.getBoundingClientRect();
    return Math.min(end, box.top + window.scrollY + box.height / 2 - window.innerHeight / 2);
  };

  const place = () => {
    if (window.location.pathname !== path) return stop();
    reserveTitleHeight();
    const thread = visibleThread();
    const offset = thread ? startOffset(thread) : null;
    if (offset === null || Math.abs(window.scrollY - Math.max(0, offset)) < 1) return;
    window.scrollTo({ top: Math.max(0, offset), behavior: "instant" });
  };

  const sizes = new ResizeObserver(place);
  const arrival = new MutationObserver(() => {
    const thread = visibleThread();
    if (!thread) return;
    if (thread.dataset.ticketStart === "top" && !linkedComment) return stop();
    arrival.disconnect();
    sizes.observe(document.body);
    sizes.observe(thread);
    place();
  });
  const stop = () => {
    start.held = false;
    arrival.disconnect();
    sizes.disconnect();
    window.clearTimeout(limit);
    gestures.forEach((gesture) => window.removeEventListener(gesture, stop, true));
  };
  const limit = window.setTimeout(stop, 10000);
  gestures.forEach((gesture) => window.addEventListener(gesture, stop, { capture: true, passive: true }));
  const start: NonNullable<Window["__ticketStart"]> = { path, held: true, stop };
  window.__ticketStart = start;
  arrival.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "style"] });
  if (visibleThread()) {
    sizes.observe(document.body);
    place();
  }
}

const currentStart = () => window.__ticketStart;

export function startTicketInPlace(standIn = false) {
  const previous = currentStart();
  if (!standIn && previous?.standIn && !previous.held && previous.path === window.location.pathname) {
    previous.standIn = false;
    return;
  }
  previous?.stop();
  window.__ticketStart = undefined;
  holdTicketStart();
  const start = currentStart();
  if (start) start.standIn = standIn;
}

export const startedAtComment = (link: string) => {
  const start = window.__ticketStart;
  return !!start?.comment && start.comment === link.split("-")[1] && start.path === window.location.pathname && !!document.querySelector("[data-ticket-start]");
};

type ScrollCorrectingList = { shouldAdjustScrollPositionOnItemSizeChange: (() => boolean) | undefined };

export function pauseScrollCorrectionWhileHeld(list: object) {
  const start = typeof window === "undefined" ? undefined : window.__ticketStart;
  const held = start?.held === true && start.path === window.location.pathname;
  (list as ScrollCorrectingList).shouldAdjustScrollPositionOnItemSizeChange = held ? () => false : undefined;
}

export const ticketStartScript = () => `(${holdTicketStart.toString()})()`;
