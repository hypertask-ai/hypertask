import { useEffect, type RefObject } from "react";

export function useCardTaskPrefetch(taskRef: RefObject<HTMLElement | null>, active: boolean, prefetchTaskDetail: () => void, deferBoardWarming: boolean) {
  useEffect(deferBoardWarming ? () => {
    const card = taskRef.current;
    if (!card) return;
    card.addEventListener("htpr-9922-task-prefetch-intent", prefetchTaskDetail);
    card.addEventListener("pointerdown", prefetchTaskDetail, { passive: true });
    return () => {
      card.removeEventListener("htpr-9922-task-prefetch-intent", prefetchTaskDetail);
      card.removeEventListener("pointerdown", prefetchTaskDetail);
    };
  } : () => {
    if (active) prefetchTaskDetail();
  }, [active, prefetchTaskDetail, deferBoardWarming, taskRef]);
}
