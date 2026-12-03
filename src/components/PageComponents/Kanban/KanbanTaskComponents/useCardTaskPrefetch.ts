import { useEffect, type RefObject } from "react";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_9922_DEFER_BOARD_WARMING_FLAG } from "@/lib/flags/keys";

export function useCardTaskPrefetch(taskRef: RefObject<HTMLElement | null>, active: boolean, prefetchTaskDetail: () => void) {
  const deferBoardWarming = useFlag(HTPR_9922_DEFER_BOARD_WARMING_FLAG);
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
