import { useCallback, useEffect } from "react";
import { useRecoilState, useRecoilValue } from "@/lib/state";
import { currentProjectAtom, dockedChatScopeAtom, dockedChatScopePickedOnBoardAtom } from "@/store";

export type DockedChatScope = number | "all" | "ticket" | null;

export function useDockedChatScope() {
  const currentBoardId = useRecoilValue(currentProjectAtom)?.id ?? null;
  const [savedScope, setSavedScope] = useRecoilState(dockedChatScopeAtom);
  const [pickedOn, setPickedOn] = useRecoilState(dockedChatScopePickedOnBoardAtom);
  const pickIsForAnotherBoard = pickedOn?.boardId !== currentBoardId;
  let dockedScope: DockedChatScope = savedScope;
  if (pickIsForAnotherBoard) dockedScope = null;
  useEffect(() => {
    if ((pickedOn) && pickIsForAnotherBoard) setPickedOn(null);
  }, [pickedOn, pickIsForAnotherBoard, setPickedOn]);
  const setDockedScope = useCallback((scope: DockedChatScope) => {
    setPickedOn({ boardId: currentBoardId });
    setSavedScope(scope);
  }, [currentBoardId, setPickedOn, setSavedScope]);
  return [dockedScope, setDockedScope] as const;
}
