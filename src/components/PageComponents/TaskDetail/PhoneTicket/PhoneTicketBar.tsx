import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRecoilValue, useSetRecoilState } from "@/lib/state";
import { phoneTicketBackAtom, phoneTicketBarSlotAtom } from "@/store";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_10923_THUMB_BUTTONS_FLAG } from "@/lib/flags/definitions/htpr-10923-thumb-buttons";
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";

const TOP_BAR_HEIGHT = 48;

function useTitleScrolledAway() {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const title = document.querySelector('[data-title-container="task-detail"]');
    if (!title) return;
    const observer = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting), { rootMargin: `-${TOP_BAR_HEIGHT}px 0px 0px 0px` });
    observer.observe(title);
    return () => observer.disconnect();
  }, []);
  return away;
}

export default function PhoneTicketBar({ children }: { children: ReactNode }) {
  const slot = useRecoilValue(phoneTicketBarSlotAtom);
  const setBack = useSetRecoilState(phoneTicketBackAtom);
  const { currentTask, onGoback } = useTaskContext();
  const titleBesideBack = useFlag(HTPR_10923_THUMB_BUTTONS_FLAG);
  const titleAway = useTitleScrolledAway();
  const goBack = useRef(onGoback);
  goBack.current = onGoback;

  useEffect(() => {
    setBack({ run: () => goBack.current() });
    return () => setBack(null);
  }, [setBack]);

  if (!slot.title || !slot.actions) return null;
  return (
    <>
      {(titleAway || !titleBesideBack) && createPortal(
        <button
          type="button"
          data-title-away={titleAway || undefined}
          aria-label="Scroll to top"
          onClick={() => window.scrollTo({ top: 0, behavior: "instant" })}
          className="h-11 min-w-0 truncate text-left text-dense font-semibold text-white-black"
        >
          {titleAway ? currentTask?.title : currentTask?.ticketNumber?.toUpperCase()}
        </button>,
        slot.title,
      )}
      {!titleBesideBack && createPortal(children, slot.actions)}
    </>
  );
}
