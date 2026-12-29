import taskDetailConfig from "@/lib/configs/taskDetail.config";
import { requestCommentSnippetPicker } from "@/lib/snippets";
import { KeyCodes } from "@/lib/constants/keyboard-handler";
import type { UserId } from "@/lib/ids";
import { canDeleteComment } from "@/lib/htc/isCommentCreatedByUser";
import { isChatSurfaceElement } from "@/lib/keyboard/chatSurfaceFocus";
import type { TaskDetailContext } from "./TaskDetailContext";
import type { TaskDetailCommand } from "./TaskDetailKeyboardContext";
import { taskDetailEditingKeymap } from "./taskDetailEditingKeymap";
import { taskDetailNavigationKeymap } from "./taskDetailNavigationKeymap";
export function dispatchTaskDetailCommand(action: TaskDetailCommand) {
  return action.run();
}

export function createTaskDetailKeyboard(context: TaskDetailContext) {
  const { showAssignModal, showCreateLabelModal, currentTask, isRecording, isApple, linksModalToggle, carousalItems, setCarousalItems, defaultCommentFocus, showShortucts, showCommentDeleteModal, isSummaryExpanded, editMode, setShowShortcuts, resetShowCommands, setShowCommentDeleteModal, setShowCreateLabelModal, setIsSummaryExpand, titleEscapeHandler, idToDelete, tipTapClassName, activeModals, showMoveModal, showPriorityModal, showEmojiPickerAtComment, setShowDropdown, showCommands, controller } = context;

  const handleKeyUp = (event: KeyboardEvent) => {
    if (controller[event.keyCode]) {
      controller[event.keyCode].pressed = false;
    }
  };
  const handleKeyDown = (e: KeyboardEvent) => {
    const classNamesToReturnFrom = [...taskDetailConfig.classNames.returnFrom];
    const cmdControl = (isApple && e.metaKey) || (!isApple && e.ctrlKey);
    if (
      cmdControl &&
      e.keyCode === KeyCodes.M &&
      !e.shiftKey &&
      !e.altKey &&
      !e.repeat &&
      !e.isComposing &&
      isChatSurfaceElement(document.activeElement) &&
      !document.querySelector(".modal") &&
      document.activeElement?.role !== "dialog" &&
      document.activeElement?.id !== taskDetailConfig.modals.htc
    ) {
      e.preventDefault();
      context.setEditMode(taskDetailConfig.editModes.comment);
      context.focusOn(taskDetailConfig.elementIds.commentInput);
      return;
    }
      if (
      document.querySelector(".modal") ||
      showAssignModal ||
      showCreateLabelModal ||
      document.getElementById(taskDetailConfig.elementIds.carouselContainer) ||
      document?.activeElement?.role === "dialog" ||
      document?.activeElement?.id === taskDetailConfig.elementIds.modalButtons ||
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.id === taskDetailConfig.modals.htc ||
      !currentTask ||
      Boolean(document.activeElement?.closest(".chatwindow")) ||
      classNamesToReturnFrom.some((className) => className === document?.activeElement?.className) ||
      document.querySelector("em-emoji-picker") ||
      isRecording ||
      document.activeElement?.id === taskDetailConfig.elementIds.boardManager
    )
      return;
    const isInsideTipTap = Boolean(
      document.activeElement?.closest(".ProseMirror")
    );
    const isInputFocused = taskDetailConfig.classNames.inputFocused.some(
      (className) => className === document.activeElement?.tagName.toLowerCase()
    );
    if (
      e.key === ";" &&
      !cmdControl &&
      !e.altKey &&
      !isInsideTipTap &&
      !isInputFocused
    ) {
      e.preventDefault();
      requestCommentSnippetPicker();
      return;
    }
    if (e.keyCode === KeyCodes.O && cmdControl && !e.shiftKey) {
      e.preventDefault();
      return linksModalToggle();
    }

    if (e.keyCode === KeyCodes.ESCAPE && carousalItems)
      return setCarousalItems(undefined);
    if (e.key === taskDetailConfig.keyboard.escape && document.activeElement?.id === taskDetailConfig.modals.htc) {
      return defaultCommentFocus();
    } else if (
      e.key === taskDetailConfig.keyboard.escape &&
      (showShortucts ||
        showCreateLabelModal ||
        showCommentDeleteModal ||
        isSummaryExpanded ||
        editMode === taskDetailConfig.editModes.title)
    ) {
      setShowShortcuts(false);
      resetShowCommands();
      setShowCommentDeleteModal(false);
      setShowCreateLabelModal(false);
      setIsSummaryExpand(false);
      if (editMode === taskDetailConfig.editModes.title) return titleEscapeHandler();
      else {
        defaultCommentFocus();
      }
      return;
    }

    if (e.ctrlKey && e.shiftKey && e.key === "#") {
      const focusedComment = context.comments?.find((comment) => Number(comment.id) === Number(idToDelete));
      if (canDeleteComment(focusedComment, context.currentUser?.id as UserId | undefined)) setShowCommentDeleteModal(true);
      return;
    }

    else if (
      (isInputFocused && e.key !== taskDetailConfig.keyboard.escape) ||
      document.activeElement?.className === tipTapClassName ||
      activeModals.includes(document.activeElement?.id!) ||
      showMoveModal ||
      showPriorityModal ||
      showEmojiPickerAtComment?.show ||
      isInsideTipTap
    )
      return;
    else if (
      e.key === taskDetailConfig.keyboard.escape &&
      !activeModals.includes(document.activeElement?.id!)
    ) {
      console.log("going back");
      document.getElementById(taskDetailConfig.elementIds.taskDetailPageBackButton)?.click();
    } else {
      resetShowCommands();
      setShowDropdown(false);
    }

    if (showCommands.show || showEmojiPickerAtComment?.show) return;
    const keyboardContext = { ...context, currentTask, handleKeyUp, handleKeyDown };
    const keymap = [
      ...taskDetailEditingKeymap(keyboardContext, e, cmdControl),
      ...taskDetailNavigationKeymap(keyboardContext, e, cmdControl),
    ];
    for (const action of keymap) {
      if (!action.matches()) continue;
      const result = dispatchTaskDetailCommand(action);
      if (result?.stop) return result.value;
    }
    return undefined;
  };
  return { handleKeyUp, handleKeyDown };
}
