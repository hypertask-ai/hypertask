"use client"
import { useTaskContext } from "@/lib/contexts/TaskDetail/TaskProvider";
import { ReactNode, useCallback, useRef , useContext } from "react";
import { MobileViewContext } from "@/lib/contexts/mobileContext";
import {
  DELIBERATE_DOUBLE_CLICK_MS,
  descriptionContainerId,
} from "@/lib/constants/TaskDetail";
import { useDoubleTap } from "@/hooks/MultiPages/useDoubleTap";
import { isTaskDetailEditTarget } from "@/lib/taskDetailEditTarget";
import { useRecoilValue } from "@/lib/state";
import { currentUserAtom } from "@/store";
import { isGuestUser } from "@/lib/demo/guest";
import {
  dispatchGuestDescriptionEditRequest,
  GUEST_DESCRIPTION_EDITOR_ID,
  GUEST_DESCRIPTION_INTERACTIVE_TARGET,
  shouldEnterGuestDescriptionEdit,
} from "@/lib/demo/guestDescriptionEdit";
import type { TaskId } from "@/lib/ids";

const DescriptionContainer = (
  {
    children
  }: {
    children: ReactNode
  }
) => {
  const _mbl = useContext(MobileViewContext);
  const currentUser = useRecoilValue(currentUserAtom);
  const isGuest = isGuestUser(currentUser);
  const { editMode, setCurrentId, currentId, setEditMode, focusOn, hasDraft, hasDraftInit, currentTask } = useTaskContext();

  const enterDescriptionEditMode = useCallback(() => {
    setEditMode("description");
    focusOn(GUEST_DESCRIPTION_EDITOR_ID, false);
    !_mbl && document.getElementById(descriptionContainerId)?.scrollIntoView({ behavior: "smooth", block: "end" })
  }, [_mbl, focusOn, setEditMode]);
  const editDescriptionHandler = useCallback(() => {
    if (editMode === "description" || editMode === "description-ai") return
    setTimeout(enterDescriptionEditMode, 100);
  }, [editMode, enterDescriptionEditMode])
  const editGuestDescriptionHandler = useCallback(() => {
    if (
      editMode === "description" ||
      editMode === "description-ai" ||
      !currentTask?.id
    ) return;

    dispatchGuestDescriptionEditRequest(window, {
      taskId: currentTask.id as TaskId,
      editorId: GUEST_DESCRIPTION_EDITOR_ID,
    });
    enterDescriptionEditMode();
  }, [currentTask?.id, editMode, enterDescriptionEditMode]);
  const handleDoubleTap = useCallback(
    () => {
      editDescriptionHandler();
    },
    [editDescriptionHandler]
  );
  const bind = useDoubleTap(handleDoubleTap, 200, {
    onSingleTap: () => setCurrentId(descriptionContainerId),
    shouldHandleEvent: (event) => isTaskDetailEditTarget(event.target, event.currentTarget),
  });

  const pressStartRef = useRef(0);
  const pressEditableRef = useRef(true);
  const rememberPressStart = useCallback((event: React.MouseEvent) => {
    if (event.detail <= 1) {
      pressStartRef.current = event.timeStamp;
      pressEditableRef.current = (isTaskDetailEditTarget(event.target, event.currentTarget));
    }
  }, []);
  const handleDesktopDoubleClick = useCallback(
    (event: React.MouseEvent) => {
      if (isGuest) return;
      if ((!pressEditableRef.current || !isTaskDetailEditTarget(event.target, event.currentTarget))) return;
      if (event.timeStamp - pressStartRef.current > DELIBERATE_DOUBLE_CLICK_MS)
        return;
      editDescriptionHandler();
    },
    [editDescriptionHandler, isGuest]
  );
  const selectDescription = useCallback(
    () => setCurrentId(descriptionContainerId),
    [setCurrentId]
  );
  const handleDesktopClick = useCallback(
    (event: React.MouseEvent) => {
      selectDescription();
      if (!isTaskDetailEditTarget(event.target, event.currentTarget)) return;

      const target = event.target;
      const isEditorSurface =
        target instanceof Element &&
        target.closest("#description-input") !== null;
      const isInteractiveTarget =
        target instanceof Element &&
        target.closest(GUEST_DESCRIPTION_INTERACTIVE_TARGET) !== null;

      if (
        shouldEnterGuestDescriptionEdit({
          isGuest,
          isMobile: _mbl,
          clickCount: event.detail,
          isEditorSurface,
          isInteractiveTarget,
        })
      ) {
        editGuestDescriptionHandler();
      }
    },
    [_mbl, editGuestDescriptionHandler, isGuest, selectDescription]
  );

  return (
    <div
      tabIndex={0}
      id={descriptionContainerId}
      data-testid="ticket-description"
      {...(_mbl
        ? { ...bind }
        : {
            onMouseDownCapture: rememberPressStart,
            onClick: handleDesktopClick,
            onDoubleClick: handleDesktopDoubleClick,
          })}
      className={`
      group/descriptionContainer
      text-emphasis 
                     
      ${descriptionContainerId}
      ${_mbl ? "py-2 my-3" : "pt-[20px] pb-1 px-[16px]"
        }
      shadow-md rounded-[4px]   w-full bg-comment-description outline-none ${hasDraft || hasDraftInit ? 'shadow-2xl border-l-[#C2CFA5]' :
          [descriptionContainerId, "description", "description-input"].includes(
            currentId!
          )
            ? `shadow-2xl ${(editMode === "description" || editMode === "description-ai")
              ? `border-l-[#C2CFA5]`
              : "border-l-selected-item-border"
            }`
            : "border-l-transparent"
        }`}
      style={{ borderLeftWidth: !_mbl ? 4 : 0 }}
    >
      {children}
    </div>
  );
};

export default DescriptionContainer;
